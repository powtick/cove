import AgentBridgeKit
import Foundation

/// High-level phase of a single domain connection's protocol handshake.
public enum DomainHandshakePhase: Hashable, Sendable {
    case idle
    case awaitingInitialize
    case awaitingHello
    case ready
}

/// Output actions emitted by the pure ``DomainEngine`` state machine.
public enum DomainEngineOutput: Equatable, Sendable {
    /// Wire bytes ready to be written to the WebSocket.
    case send(Data, requestID: RequestID?)
    /// Two-step handshake (`initialize` + `_cove/hello`) succeeded.
    case connected(HelloResult)
    /// Hub rejected the client because it is older than `min_client`.
    case clientOutdated(minVersion: String)
    /// No common `_cove` API version; hub needs to be updated.
    case hubOutdated(supportedAPI: [Int])
    /// Handshake failed with a structured RPC error.
    case handshakeFailed(CoveRPCError)
    /// Typed response to a caller's `_cove/*` or raw RPC request.
    case response(id: RequestID, result: JSONValue)
    /// Structured error response to a caller's `_cove/*` or raw RPC request.
    case error(id: RequestID, error: CoveRPCError)
    /// Request timed out according to the injected `tick(nowMs:)` clock.
    case timedOut(id: RequestID)
    /// Response or event from an ABP-native session/terminal flow routed by `ClientEngine`.
    case abpEvent(ClientOutput)
    /// `_cove/watch` acknowledgement; `resets` lists topics whose cursors require a full re-fetch.
    case topicWatchAcknowledged(acks: [WatchResult.Subscription], resets: [TopicKey])
    /// Validated `_cove/changed` update ready to apply to the domain model.
    case topicChanged(ChangedParams)
    /// Topic sequence gap or epoch change detected; re-fetch list and re-watch.
    case topicNeedsReset(TopicKey)
    /// Hub announced it is closing this connection (`_cove/connection/closing`).
    case connectionClosing(ConnectionClosingParams)
    /// Watched workspace path changed (`_cove/fs/changed`).
    case fsChanged(FsChangedParams)
    /// Setup terminal emitted an agent login URL or device code (`_cove/agent/login_hinted`).
    case agentLoginHinted(AgentLoginHintedParams)
    /// Forwarded `hosts/changed` notification from ABP.
    case hostChanged(HostInfo)
    /// Forward-compatible hook for unknown `_<ns>/...` notifications.
    case extensionNotification(method: String, params: JSONValue?)
    /// Transport or protocol failure requiring reconnect.
    case protocolFailure(String)
}

/// Pure, I/O-free state machine wrapping `AgentBridgeKit.ClientEngine` with Cove's handshake,
/// `_cove/*` typed RPC routing, topic watch cursor tracking, and extension notifications.
public struct DomainEngine: Sendable {
    public let domainID: String
    public let clientVersion: String
    public let clientName: String
    public let supportedAPIVersions: [Int]

    public private(set) var phase: DomainHandshakePhase = .idle
    public private(set) var helloResult: HelloResult?
    public private(set) var watchTracker = TopicWatchTracker()
    public private(set) var abp: ClientEngine

    private let configuration: ClientConfiguration
    private var frameDecoder: FrameDecoder
    private var initializeRequestID: RequestID?
    private var helloRequestID: RequestID?
    private var watchRequestAfterKeys: [RequestID: Set<TopicKey>] = [:]
    private var highestRequestID = 0
    private var minActiveRequestID = 1

    public init(
        domainID: String,
        clientVersion: String,
        supportedAPIVersions: [Int] = CoveKit.supportedCoveAPIVersions,
        clientName: String = "cove-ios",
        configuration: ClientConfiguration = ClientConfiguration(
            capabilities: Capabilities([
                "stream.delta@1": [:],
                "session.status@1": [:],
            ])
        )
    ) {
        self.domainID = domainID
        self.clientVersion = clientVersion
        self.clientName = clientName
        self.supportedAPIVersions = supportedAPIVersions
        self.configuration = configuration
        self.frameDecoder = FrameDecoder(maxPayload: configuration.maxFramePayload)
        self.abp = ClientEngine(configuration: configuration)
    }

    /// Starts the two-step handshake (`initialize` → `_cove/hello`) once the WebSocket opens.
    public mutating func transportOpened() -> [DomainEngineOutput] {
        phase = .awaitingInitialize
        initializeRequestID = nil
        helloRequestID = nil
        watchRequestAfterKeys.removeAll()
        watchTracker.clearResetBuffers()
        frameDecoder = FrameDecoder(maxPayload: configuration.maxFramePayload)

        let abpOutputs = abp.initialize(client: ClientInfo(name: clientName, version: clientVersion))
        var results: [DomainEngineOutput] = []
        for output in abpOutputs {
            if case .send(let bytes, let requestID) = output {
                recordRequestID(requestID)
                if initializeRequestID == nil {
                    initializeRequestID = requestID
                }
                results.append(.send(bytes, requestID: requestID))
            } else {
                results.append(contentsOf: translateABPOutput(output))
            }
        }
        return results
    }

    /// Resets transient transport state when the underlying WebSocket closes.
    ///
    /// Preserves both `watchTracker` cursors and subscribed ABP session snapshots/cursors so
    /// `_cove/watch { after }` and `session/subscribe { after }` can replay cleanly after reconnect.
    public mutating func transportClosed() {
        phase = .idle
        initializeRequestID = nil
        helloRequestID = nil
        watchRequestAfterKeys.removeAll()
        watchTracker.clearResetBuffers()
        frameDecoder = FrameDecoder(maxPayload: configuration.maxFramePayload)
        minActiveRequestID = highestRequestID + 1
    }

    /// Clears all watched topics and ABP session snapshots (used when the paired credential is revoked).
    public mutating func resetAllState() {
        transportClosed()
        helloResult = nil
        watchTracker = TopicWatchTracker()
        abp = ClientEngine(configuration: configuration)
        highestRequestID = 0
        minActiveRequestID = 1
    }

    /// Returns the last applied ABP cursor for a subscribed session, preserved across reconnects
    /// for `session/subscribe { after }`.
    public func sessionCursor(for sessionID: String) -> Cursor? {
        abp.session(sessionID)?.cursor
    }

    /// Resume a dismissed detail from the same pages used for its first paint.
    mutating func restoreSession(_ snapshot: SessionSnapshot) {
        abp.restoreSession(snapshot)
    }

    /// Returns the preserved ABP snapshot for a subscribed session, if any.
    public func sessionSnapshot(for sessionID: String) -> SessionSnapshot? {
        abp.session(sessionID)
    }

    /// All currently preserved ABP session cursors keyed by session ID.
    public var subscribedSessionCursors: [String: Cursor] {
        var result: [String: Cursor] = [:]
        for snapshot in abp.sessions {
            result[snapshot.session.id] = snapshot.cursor
        }
        return result
    }

    /// Feeds raw binary WebSocket frame bytes into the state machine.
    public mutating func receive(_ data: Data) -> [DomainEngineOutput] {
        let (frames, frameError) = frameDecoder.push(data)
        var outputs: [DomainEngineOutput] = []
        for frame in frames {
            // Only forward complete, valid frames into `abp` so its internal `FrameDecoder`
            // stays clean across reconnects without discarding subscribed session snapshots.
            let abpOutputs = abp.receive(frame.encoded)
            outputs.append(contentsOf: abpOutputs.flatMap { translateABPOutput($0) })
        }
        if let frameError {
            outputs.append(.protocolFailure(String(describing: frameError)))
        }
        return outputs
    }

    /// Advances the injected clock (in milliseconds) to expire overdue requests deterministically.
    public mutating func tick(nowMs: Int) -> [DomainEngineOutput] {
        let abpOutputs = abp.tick(nowMs: nowMs)
        return abpOutputs.flatMap { translateABPOutput($0) }
    }

    /// Encodes a typed generated ``CoveMethod`` request and returns the wire frame and request ID.
    public mutating func call<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>,
        _ params: Params
    ) throws -> (requestID: RequestID, outputs: [DomainEngineOutput]) {
        let encoded = try method.encode(params)
        return sendRawRequest(method: method.name, params: encoded)
    }

    /// Sends a generic JSON-RPC request (`_cove/*` or ABP method) tracked by request ID.
    public mutating func sendRawRequest(
        method: String,
        params: JSONValue = .object([:])
    ) -> (requestID: RequestID, outputs: [DomainEngineOutput]) {
        let abpOutputs = abp.request(method: method, params: params)
        var requestID: RequestID = .int(0)
        var outputs: [DomainEngineOutput] = []
        for output in abpOutputs {
            if case .send(let bytes, let reqID) = output {
                recordRequestID(reqID)
                if let reqID {
                    requestID = reqID
                }
                outputs.append(.send(bytes, requestID: reqID))
            } else {
                outputs.append(contentsOf: translateABPOutput(output))
            }
        }
        return (requestID, outputs)
    }

    /// Issues an ABP-native session/command call via `ClientEngine`.
    public mutating func sendABPCommand(_ command: Command) -> [DomainEngineOutput] {
        abp.command(command).flatMap { translateABPOutput($0) }
    }

    /// Types into an attached terminal; nil while it is not attached.
    mutating func terminalInput(session: String, bytes: Data) -> [DomainEngineOutput]? {
        guard let channel = abp.terminalChannel(session: session) else { return nil }
        return abp.terminalInput(channel: channel, bytes: bytes).flatMap { translateABPOutput($0) }
    }

    /// Registers one or more topics and emits a `_cove/watch` request.
    public mutating func watch(
        _ subscriptions: [(key: TopicKey, after: Cursor?, live: Bool?)]
    ) -> [DomainEngineOutput] {
        guard !subscriptions.isEmpty else { return [] }
        let wireSubs = subscriptions.map { watchTracker.register($0.key, after: $0.after, live: $0.live) }
        return sendWatchParams(WatchParams(subscriptions: wireSubs))
    }

    /// Re-subscribes all currently tracked topics after a reconnect using stored cursors.
    /// Topics of a module the hub has off by now are let go: one of them would have the whole request refused.
    public mutating func resubscribeTrackedTopics() -> [DomainEngineOutput] {
        if let modules = helloResult?.modules {
            watchTracker.retain { $0.module.map(modules.contains) ?? true }
        }
        let params = watchTracker.resubscribeParams()
        guard !params.subscriptions.isEmpty else { return [] }
        return sendWatchParams(params)
    }

    /// Unregisters topics and emits a `_cove/unwatch` request.
    public mutating func unwatch(_ keys: [TopicKey]) -> [DomainEngineOutput] {
        guard !keys.isEmpty else { return [] }
        let params = watchTracker.unregister(keys)
        guard let encoded = try? CoveOps.unwatch.encode(params) else { return [] }
        return abp.request(method: CoveOps.unwatch.name, params: encoded).flatMap { translateABPOutput($0) }
    }

    /// Updates a topic's stored cursor directly (e.g. cache hydration).
    public mutating func updateTopicCursor(_ cursor: Cursor, for key: TopicKey) {
        watchTracker.setCursor(cursor, for: key)
    }

    /// Atomically commits a reset refetch baseline and drains contiguous buffered deltas.
    public mutating func completeTopicReset(baseline: Cursor, for key: TopicKey) -> TopicResetCompletion {
        watchTracker.completeReset(baseline: baseline, for: key)
    }

    // MARK: Private Translation

    private mutating func sendWatchParams(_ params: WatchParams) -> [DomainEngineOutput] {
        guard let encoded = try? CoveOps.watch.encode(params) else { return [] }
        let afterKeys: Set<TopicKey> = Set(
            params.subscriptions.compactMap { sub in
                guard sub.after != nil else { return nil }
                return TopicKey(topic: CoveTopic(watchParamTopic: sub.topic), key: sub.key)
            }
        )
        let abpOutputs = abp.request(method: CoveOps.watch.name, params: encoded)
        var outputs: [DomainEngineOutput] = []
        for output in abpOutputs {
            if case .send(let bytes, let reqID) = output {
                recordRequestID(reqID)
                if let reqID {
                    watchRequestAfterKeys[reqID] = afterKeys
                }
                outputs.append(.send(bytes, requestID: reqID))
            } else {
                outputs.append(contentsOf: translateABPOutput(output))
            }
        }
        return outputs
    }

    private mutating func recordRequestID(_ requestID: RequestID?) {
        if case .int(let value) = requestID {
            highestRequestID = max(highestRequestID, value)
        }
    }

    private func isStaleRequest(_ requestID: RequestID) -> Bool {
        if case .int(let value) = requestID {
            return value < minActiveRequestID
        }
        return false
    }

    private mutating func translateABPOutput(_ output: ClientOutput) -> [DomainEngineOutput] {
        switch output {
        case .send(let bytes, let requestID):
            recordRequestID(requestID)
            return [.send(bytes, requestID: requestID)]

        case .response(let id, let outcome):
            guard !isStaleRequest(id) else { return [] }
            return handleResponse(id: id, outcome: outcome)

        case .timedOut(let id):
            guard !isStaleRequest(id) else { return [] }
            if id == initializeRequestID || id == helloRequestID {
                initializeRequestID = nil
                helloRequestID = nil
                phase = .idle
                return [.protocolFailure("Handshake timed out")]
            }
            watchRequestAfterKeys.removeValue(forKey: id)
            return [.timedOut(id: id)]

        case .hostChanged(let host):
            return [.hostChanged(host)]

        case .notification(let method, let params):
            return handleNotification(method: method, params: params)

        case .protocolError:
            return [.abpEvent(output)]

        case .fatal(let frameError):
            return [.protocolFailure(String(describing: frameError))]

        default:
            return [.abpEvent(output)]
        }
    }

    private mutating func sendCoveHello() -> [DomainEngineOutput] {
        let params = HelloParams(
            api: supportedAPIVersions,
            client: HelloParams.ClientParams(kind: .ios, version: clientVersion)
        )
        guard let encoded = try? CoveOps.hello.encode(params) else {
            return [.protocolFailure("Failed to encode _cove/hello params")]
        }
        let abpOutputs = abp.request(method: CoveOps.hello.name, params: encoded)
        var outputs: [DomainEngineOutput] = []
        for output in abpOutputs {
            if case .send(let bytes, let reqID) = output {
                recordRequestID(reqID)
                helloRequestID = reqID
                outputs.append(.send(bytes, requestID: reqID))
            } else {
                outputs.append(contentsOf: translateABPOutput(output))
            }
        }
        return outputs
    }

    private mutating func handleResponse(
        id: RequestID,
        outcome: Result<JSONValue, RPCError>
    ) -> [DomainEngineOutput] {
        if id == initializeRequestID {
            initializeRequestID = nil
            switch outcome {
            case .success:
                phase = .awaitingHello
                return sendCoveHello()
            case .failure(let rpcError):
                return handleHandshakeError(rpcError)
            }
        }

        if id == helloRequestID {
            helloRequestID = nil
            switch outcome {
            case .success(let result):
                do {
                    let decoded = try CoveOps.hello.decodeResult(result)
                    helloResult = decoded
                    phase = .ready
                    return [.connected(decoded)]
                } catch {
                    phase = .idle
                    return [.protocolFailure("Malformed _cove/hello result: \(error)")]
                }
            case .failure(let rpcError):
                return handleHandshakeError(rpcError)
            }
        }

        if let afterKeys = watchRequestAfterKeys.removeValue(forKey: id) {
            switch outcome {
            case .success(let result):
                do {
                    let watchResult = try CoveOps.watch.decodeResult(result)
                    let resets = watchTracker.applyWatchResult(watchResult, requestedAfter: afterKeys)
                    return [.topicWatchAcknowledged(acks: watchResult.subscriptions, resets: resets)]
                } catch {
                    return [.protocolFailure("Malformed _cove/watch result: \(error)")]
                }
            case .failure(let rpcError):
                return [.error(id: id, error: CoveRPCError(rpcError: rpcError))]
            }
        }

        switch outcome {
        case .success(let result):
            return [.response(id: id, result: result)]
        case .failure(let rpcError):
            return [.error(id: id, error: CoveRPCError(rpcError: rpcError))]
        }
    }

    private mutating func handleHandshakeError(_ rpcError: RPCError) -> [DomainEngineOutput] {
        phase = .idle
        let coveError = CoveRPCError(rpcError: rpcError)
        if coveError.matches(.clientOutdated) {
            return [.clientOutdated(minVersion: coveError.minClientVersion ?? "")]
        }
        if coveError.matches(.unsupportedVersion) {
            let hubAPIs = coveError.supportedAPIVersions ?? []
            let maxClientAPI = supportedAPIVersions.max() ?? 1
            if !hubAPIs.isEmpty, hubAPIs.allSatisfy({ $0 > maxClientAPI }) {
                return [.clientOutdated(minVersion: coveError.minClientVersion ?? "")]
            }
            return [.hubOutdated(supportedAPI: hubAPIs)]
        }
        return [.handshakeFailed(coveError)]
    }

    private mutating func handleNotification(method: String, params: JSONValue?) -> [DomainEngineOutput] {
        switch method {
        case CoveNotifications.changed.name:
            guard let params, let changed = try? CoveNotifications.changed.decodeParams(params) else {
                return []
            }
            switch watchTracker.receive(changed) {
            case .apply(let validated):
                return [.topicChanged(validated)]
            case .duplicate, .buffered, .ignoredUnknown:
                return []
            case .needsReset(let key):
                return [.topicNeedsReset(key)]
            }

        case CoveNotifications.connectionClosing.name:
            guard let params, let decoded = try? CoveNotifications.connectionClosing.decodeParams(params) else {
                return []
            }
            return [.connectionClosing(decoded)]

        case CoveNotifications.fsChanged.name:
            guard let params, let decoded = try? CoveNotifications.fsChanged.decodeParams(params) else {
                return []
            }
            return [.fsChanged(decoded)]

        case CoveNotifications.agentLoginHinted.name:
            guard let params, let decoded = try? CoveNotifications.agentLoginHinted.decodeParams(params) else {
                return []
            }
            return [.agentLoginHinted(decoded)]

        default:
            return [.extensionNotification(method: method, params: params)]
        }
    }
}

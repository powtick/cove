import AgentBridgeKit
import Foundation

/// Manages one domain's WebSocket lifecycle, pinned TLS transport, handshake, concurrent address
/// selection, exponential backoff, and typed `_cove/*` / ABP RPC calls.
public actor DomainClient {
    public typealias EventHandler = @Sendable (DomainClientEvent) async -> Void
    public typealias SleepFunction = @Sendable (Int) async throws -> Void
    public typealias ClockFunction = @Sendable () -> Int
    public typealias JitterSource = @Sendable () -> Double

    private static let monotonicOrigin = ContinuousClock.now

    /// Monotonic milliseconds elapsed since process start; advances across device sleep.
    public static func defaultNowMs() -> Int {
        let elapsed = monotonicOrigin.duration(to: ContinuousClock.now)
        let (seconds, attoseconds) = elapsed.components
        return Int(seconds) * 1_000 + Int(attoseconds / 1_000_000_000_000_000)
    }

    public internal(set) var domain: DomainRecord
    public private(set) var connectionState: DomainConnectionState = .disconnected
    public private(set) var helloResult: HelloResult?

    var credential: DomainCredential?
    let transport: any WebSocketTransport
    let httpTransport: (any HTTPTransport)?
    let backoff: BackoffPolicy
    let liveness: ConnectionLivenessPolicy
    let jitterSource: JitterSource
    let sleepMs: SleepFunction
    let nowMs: ClockFunction
    let onEvent: EventHandler

    var engine: DomainEngine
    var dials: [String: Dial] = [:]
    var relayWait: Task<Void, Never>?
    var recovery = Recovery()
    var dialOrder: [String] = []
    var rejections: [String: Rejection] = [:]
    var activeConnection: (any WebSocketConnection)?
    var activeConnectionGeneration: UInt64 = 0
    var lastDialedAddress: String?
    var lastInboundAtMs: Int?
    var receiveTask: Task<Void, Never>?
    var reconnectTask: Task<Void, Never>?
    var watchdogTask: Task<Void, Never>?
    var foregroundProbeTask: Task<Void, Never>?
    var foregroundProbeGeneration: UInt64?
    var pendingClosingDisposition: ClosingDisposition?
    var shouldReconnect = false
    var attemptCount = 0
    /// When true, the current connection attempt is an automatic background retry (e.g. from
    /// `.hubOutdated`) that preserves the visible terminal state until connected or a different outcome arrives.
    var activeAttemptPreservesState = false

    var pendingCalls = PendingCallTable()
    var pendingFork: (session: String, turns: Int)?
    var confirmedRewinds: [String: (epoch: Int, removed: Set<String>)] = [:]
    var closedDetailSnapshots: [SessionSnapshot] = []
    var detailOwners: [String: DetailSubscription] = [:]
    var detailCloseJobs: [String: Task<Void, Never>] = [:]
    /// Terminals shown as text, by session.
    var terminals: [String: TerminalReading] = [:]

    public init(
        domain: DomainRecord,
        credential: DomainCredential?,
        clientVersion: String,
        supportedAPIVersions: [Int] = CoveKit.supportedCoveAPIVersions,
        transport: any WebSocketTransport,
        httpTransport: (any HTTPTransport)? = nil,
        backoff: BackoffPolicy = BackoffPolicy(),
        liveness: ConnectionLivenessPolicy = ConnectionLivenessPolicy(),
        jitterSource: @escaping JitterSource = { 0.0 },
        sleepMs: @escaping SleepFunction = { ms in
            try await Task.sleep(nanoseconds: UInt64(max(0, ms)) * 1_000_000)
        },
        nowMs: @escaping ClockFunction = DomainClient.defaultNowMs,
        onEvent: @escaping EventHandler
    ) {
        self.domain = domain
        self.credential = credential
        self.transport = transport
        if let httpTransport {
            self.httpTransport = httpTransport
        } else {
            #if canImport(Security) && canImport(CryptoKit)
                self.httpTransport = (transport is URLSessionWebSocketTransport) ? URLSessionHTTPTransport() : nil
            #else
                self.httpTransport = nil
            #endif
        }
        self.backoff = backoff
        self.liveness = liveness
        self.jitterSource = jitterSource
        self.sleepMs = sleepMs
        self.nowMs = nowMs
        self.onEvent = onEvent
        self.engine = DomainEngine(
            domainID: domain.id,
            clientVersion: clientVersion,
            supportedAPIVersions: supportedAPIVersions
        )
    }

    deinit {
        recovery.timer?.cancel()
        recovery.probe?.cancel()
        #if canImport(Network)
            recovery.changes?.cancel()
        #endif
        watchdogTask?.cancel()
        reconnectTask?.cancel()
        receiveTask?.cancel()
        foregroundProbeTask?.cancel()
    }

    /// Updates domain metadata (e.g. dynamic `addrs` changes received on the `domain` topic).
    public func updateDomain(_ updated: DomainRecord) async {
        guard updated.id == domain.id else { return }
        if updated.fingerprint != domain.fingerprint {
            await disconnect()
        }
        let changed = domain.addresses != updated.addresses || domain.relayAddr != updated.relayAddr
        domain = updated
        if changed {
            stopDirect()
            watchDirect()
        }
    }

    /// Updates the bearer credential (for example after pairing again).
    public func updateCredential(_ newCredential: DomainCredential?) {
        credential = newCredential
    }

    /// Starts connecting and keeps reconnecting on transient failures until ``disconnect()`` or a terminal error.
    public func start() async {
        cancelReconnectTask()
        shouldReconnect = true
        attemptCount = 0
        await performConnectOnce(preserveVisibleState: false)
    }

    /// Immediately attempts one connection cycle (also usable deterministically in tests without waiting on backoff).
    public func connectOnce() async {
        cancelReconnectTask()
        await performConnectOnce(preserveVisibleState: false)
    }

    func performConnectOnce(preserveVisibleState: Bool) async {
        guard !Task.isCancelled else { return }
        reconnectTask = nil
        guard await tearDownActiveConnection() == activeConnectionGeneration else { return }

        guard let credential else {
            activeAttemptPreservesState = false
            await setState(.credentialRevoked)
            return
        }

        let addresses = domain.dialAddresses
        guard let address = addresses.first else {
            await handleConnectionFailure(.noAddresses)
            return
        }
        activeAttemptPreservesState = preserveVisibleState
        pendingClosingDisposition = nil
        let generation = activeConnectionGeneration
        if !preserveVisibleState {
            await setState(.connecting(address: address, attempt: attemptCount + 1))
        }
        guard generation == activeConnectionGeneration, !Task.isCancelled else { return }
        beginDials(addresses, credential: credential, generation: generation)
    }

    /// Cleanly disconnects and stops automatic reconnection.
    public func disconnect() async {
        shouldReconnect = false
        activeAttemptPreservesState = false
        cancelReconnectTask()
        guard await tearDownActiveConnection() == activeConnectionGeneration else { return }
        await setState(.disconnected)
    }

    /// Calls a typed generated ``CoveMethod`` operation and decodes its typed result. `timeoutMs`: by default the method's.
    public func call<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>,
        _ params: Params,
        timeoutMs: Int? = nil
    ) async throws -> Result {
        let encoded: JSONValue
        do {
            encoded = try method.encode(params)
        } catch {
            throw CoveCallError.encodingFailed(String(describing: error))
        }

        let raw = try await callRaw(
            method: method.name, params: encoded, timeoutMs: timeoutMs ?? method.timeoutMs)
        do {
            return try method.decodeResult(raw)
        } catch {
            throw CoveCallError.decodingFailed(String(describing: error))
        }
    }

    #if DEBUG
        private var sample: (@Sendable (String, JSONValue) async throws -> JSONValue)?

        func setSample(_ handler: @escaping @Sendable (String, JSONValue) async throws -> JSONValue) {
            sample = handler
        }
    #endif

    /// Calls a raw JSON-RPC method (`_cove/*` or ABP method) and awaits its JSON result.
    public func callRaw(
        method: String,
        params: JSONValue = .object([:]),
        timeoutMs: Int = 30_000
    ) async throws -> JSONValue {
        #if DEBUG
            if let sample { return try await sample(method, params) }
        #endif
        guard engine.phase == .ready, activeConnection != nil else {
            throw CoveCallError.notConnected
        }

        let write = SharedConstants.routeWrites.contains(method)
        if write { beginTransfer() }
        defer { if write { endTransfer() } }
        let (requestID, outputs) = engine.sendRawRequest(method: method, params: params)

        return try await withCheckedThrowingContinuation { continuation in
            let timeoutTask = makeCallTimeoutTask(for: requestID, timeoutMs: timeoutMs)
            pendingCalls.register(requestID, continuation: continuation, timeoutTask: timeoutTask)
            Task { [weak self] in
                await self?.processEngineOutputs(outputs)
            }
        }
    }

    /// Sends an ABP-native session/command frame via `ClientEngine`.
    public func sendABPCommand(_ command: Command) async {
        let outputs = engine.sendABPCommand(command)
        await processEngineOutputs(outputs)
    }

    /// Subscribes to one or more `_cove/watch` topics.
    public func watch(_ subscriptions: [(key: TopicKey, after: Cursor?, live: Bool?)]) async {
        let outputs = engine.watch(subscriptions)
        if engine.phase == .ready {
            await processEngineOutputs(outputs)
        }
    }

    /// Unsubscribes from one or more `_cove/watch` topics.
    public func unwatch(_ keys: [TopicKey]) async {
        let outputs = engine.unwatch(keys)
        if engine.phase == .ready {
            await processEngineOutputs(outputs)
        }
    }

    /// Updates a topic's stored cursor directly (e.g. cache hydration before connecting).
    public func updateTopicCursor(_ cursor: Cursor, for key: TopicKey) {
        engine.updateTopicCursor(cursor, for: key)
    }

    /// Atomically commits a reset refetch's baseline cursor and drains contiguous buffered deltas.
    public func completeTopicReset(baseline: Cursor, for key: TopicKey) -> TopicResetCompletion {
        engine.completeTopicReset(baseline: baseline, for: key)
    }

    /// Returns the last known cursor for a watched topic, if any.
    public func topicCursor(for key: TopicKey) -> Cursor? {
        engine.watchTracker.cursor(for: key)
    }

    /// Returns the last applied ABP cursor for a subscribed session (preserved across reconnects).
    public func sessionCursor(for sessionID: String) -> Cursor? {
        engine.sessionCursor(for: sessionID)
    }

    /// Returns the preserved ABP snapshot for a subscribed session, if any.
    public func sessionSnapshot(for sessionID: String) -> SessionSnapshot? {
        engine.sessionSnapshot(for: sessionID)
    }

    /// All currently preserved ABP session cursors keyed by session ID.
    public var subscribedSessionCursors: [String: Cursor] {
        engine.subscribedSessionCursors
    }

    /// Clears all tracked watches and preserved ABP session state (used on revocation or disable).
    public func resetSessionAndWatchState() {
        engine.resetAllState()
        closedDetailSnapshots.removeAll()
        confirmedRewinds.removeAll()
        pendingFork = nil
        detailOwners.removeAll()
        helloResult = nil
    }

    // MARK: Private Receive & Dispatch

    func processEngineOutputs(_ outputs: [DomainEngineOutput]) async {
        let generation = activeConnectionGeneration
        for output in outputs {
            guard generation == activeConnectionGeneration else { return }
            switch output {
            case .send(let bytes, let requestID):
                guard let activeConnection else {
                    if let requestID {
                        pendingCalls.fail(requestID, with: CoveCallError.disconnected)
                    }
                    continue
                }
                do {
                    try await activeConnection.send(bytes)
                } catch {
                    if let requestID {
                        pendingCalls.fail(requestID, with: CoveCallError.disconnected)
                    }
                    guard generation == activeConnectionGeneration else { return }
                    await handleConnectionFailure(.network("send failed: \(error)"))
                    return
                }

            case .connected(let result):
                helloResult = result
                attemptCount = 0
                activeAttemptPreservesState = false
                lastInboundAtMs = nowMs()
                startWatchdog(generation: generation)
                await setState(.connected)
                guard generation == activeConnectionGeneration else { return }
                await onEvent(.connected(result))
                guard generation == activeConnectionGeneration else { return }
                let resub = engine.resubscribeTrackedTopics()
                if !resub.isEmpty {
                    await processEngineOutputs(resub)
                }
                guard generation == activeConnectionGeneration else { return }
                resubscribeOpenSessions()
                reattachTerminals()

            case .clientOutdated, .hubOutdated, .handshakeFailed:
                // Handshake outputs belong to the candidate that produced them.
                break

            case .response(let id, let value):
                pendingCalls.resolve(id, with: value)

            case .error(let id, let error):
                pendingCalls.fail(id, with: CoveCallError.rpc(error))

            case .timedOut(let id):
                pendingCalls.fail(id, with: CoveCallError.timedOut)

            case .topicWatchAcknowledged(let acks, let resets):
                await onEvent(.topicWatchAcknowledged(acks: acks, resets: resets))

            case .topicChanged(let event):
                await onEvent(.topicChanged(event))

            case .topicNeedsReset(let key):
                await onEvent(.topicNeedsReset(key))

            case .connectionClosing(let params):
                let disposition = dispositionForClosing(params.reason)
                pendingClosingDisposition = disposition
                if case .reconnect = disposition {
                    // Wait for close and reconnect via normal backoff.
                } else {
                    shouldReconnect = false
                }
                await onEvent(.closing(params.reason, disposition: disposition))

            case .fsChanged(let params):
                await onEvent(.fsChanged(params))

            case .agentLoginHinted(let params):
                await onEvent(.agentLoginHinted(params))

            case .hostChanged(let host):
                await onEvent(.hostChanged(host))

            case .abpEvent(.terminal(let channel, let bytes)):
                receiveTerminal(channel: channel, bytes: bytes)

            case .abpEvent(let abpOutput):
                await onEvent(.abpEvent(abpOutput))

            case .extensionNotification(let method, let params):
                await onEvent(.extensionNotification(method: method, params: params))

            case .protocolFailure(let detail):
                await handleConnectionFailure(.protocolFatal(detail))
            }
        }
    }

    func setState(_ newState: DomainConnectionState) async {
        guard connectionState != newState else { return }
        connectionState = newState
        await onEvent(.stateChanged(newState))
    }
}

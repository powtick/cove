import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Deterministic in-memory WebSocket connection for unit tests without sockets or timers.
private actor FakeWebSocketConnection: WebSocketConnection {
    nonisolated let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private var unreadFrames: [Data] = []
    private var frameWaiters: [CheckedContinuation<Data, Never>] = []

    init() {
        let (stream, continuation) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.continuation = continuation
    }

    func send(_ data: Data) async throws {
        if !frameWaiters.isEmpty {
            let waiter = frameWaiters.removeFirst()
            waiter.resume(returning: data)
        } else {
            unreadFrames.append(data)
        }
    }

    func close(code: Int, reason: String?) async {
        continuation.yield(.closed(.normal))
        continuation.finish()
    }

    nonisolated func yield(_ event: TransportEvent) {
        continuation.yield(event)
    }

    nonisolated func finish() {
        continuation.finish()
    }

    /// Suspends until the next outgoing WebSocket frame is sent (event-driven, zero polling).
    func nextSentFrame() async -> Data {
        if !unreadFrames.isEmpty {
            return unreadFrames.removeFirst()
        }
        return await withCheckedContinuation { waiter in
            frameWaiters.append(waiter)
        }
    }
}

/// Deterministic WebSocketTransport yielding a pre-wired fake connection.
private actor FakeWebSocketTransport: WebSocketTransport {
    private let connection: FakeWebSocketConnection
    private var lastURL: URL?
    private var lastToken: String?

    init(connection: FakeWebSocketConnection) {
        self.connection = connection
    }

    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        lastURL = url
        lastToken = bearerToken
        return connection
    }

    func capturedConnectInfo() -> (url: URL?, token: String?) {
        (lastURL, lastToken)
    }
}

@Suite("DomainEngine & TopicWatch")
struct EngineTests {
    private static let sampleDigest = Data((0..<32).map(UInt8.init))

    @Test func handshakeRunsInitializeThenCoveHelloAndParsesConstants() throws {
        var engine = DomainEngine(domainID: "hub-1", clientVersion: "0.1.0")
        let initOutputs = engine.transportOpened()
        let initReqID = try #require(firstRequestID(in: initOutputs))
        #expect(engine.phase == .awaitingInitialize)

        let afterInit = engine.receive(rpcSuccessFrame(id: initReqID, result: sampleInitializeResult()))
        let helloReqID = try #require(firstRequestID(in: afterInit))
        #expect(engine.phase == .awaitingHello)

        let afterHello = engine.receive(rpcSuccessFrame(id: helloReqID, result: sampleHelloResult()))
        #expect(engine.phase == .ready)

        var connected: HelloResult?
        for output in afterHello {
            if case .connected(let result) = output {
                connected = result
            }
        }
        let hello = try #require(connected)
        #expect(hello.api == CoveAPI.version)
        #expect(hello.hub.id == "hub-1")
        #expect(hello.hub.name == "Workshop")
        #expect(hello.client.id == "cli-1")
        #expect(hello.client.device == "dev-ios-1")
        #expect(hello.constants.resourceWarnPercent == 70)
        #expect(hello.constants.resourceCriticalPercent == 90)
    }

    @Test func handshakeSurfacesClientOutdatedAndHubOutdated() throws {
        var engine1 = DomainEngine(domainID: "hub-1", clientVersion: "0.1.0")
        let initID1 = try #require(firstRequestID(in: engine1.transportOpened()))
        let out1 = engine1.receive(
            rpcErrorFrame(
                id: initID1,
                code: -32_007,
                message: "Client outdated",
                data: .object(["name": .string("client_outdated"), "min_version": .string("0.2.0")])
            )
        )
        #expect(out1 == [.clientOutdated(minVersion: "0.2.0")])

        var engine2 = DomainEngine(domainID: "hub-1", clientVersion: "0.1.0", supportedAPIVersions: [2])
        let initID2 = try #require(firstRequestID(in: engine2.transportOpened()))
        let helloID2 = try #require(
            firstRequestID(in: engine2.receive(rpcSuccessFrame(id: initID2, result: sampleInitializeResult())))
        )
        let out2 = engine2.receive(
            rpcErrorFrame(
                id: helloID2,
                code: -32_007,
                message: "Unsupported API",
                data: .object(["name": .string("unsupported_version"), "api": .array([.number(1)])])
            )
        )
        #expect(out2 == [.hubOutdated(supportedAPI: [1])])
    }

    @Test func typedGeneratedOperationAndTimeoutUseInjectedClock() throws {
        var engine = DomainEngine(
            domainID: "hub-1",
            clientVersion: "0.1.0",
            configuration: ClientConfiguration(requestTimeoutMs: 5_000)
        )
        let initID = try #require(firstRequestID(in: engine.transportOpened()))
        let helloID = try #require(
            firstRequestID(in: engine.receive(rpcSuccessFrame(id: initID, result: sampleInitializeResult())))
        )
        _ = engine.receive(rpcSuccessFrame(id: helloID, result: sampleHelloResult()))

        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let expectedTarget = ConnectTarget(hubID: "hub-1", addrs: ["studio.local:47600"], fingerprint: fp.base64)
        let expectedLink = ConnectLink.format(expectedTarget)

        let (callID, callOutputs) = try engine.call(
            CoveOps.clientCreatePairing,
            ClientCreatePairingParams(requestID: "req-1")
        )
        #expect(callOutputs.count == 1)

        let expiresAt = Timestamp(rawValue: "2026-12-07T00:10:00Z")
        let replyOutputs = engine.receive(
            rpcSuccessFrame(
                id: callID,
                result: .object([
                    "code": .string("cvt_one_time"),
                    "link": .string(expectedLink),
                    "expires_at": .string(expiresAt.rawValue),
                ])
            )
        )
        var decoded: ClientCreatePairingResult?
        for output in replyOutputs {
            if case .response(let id, let result) = output, id == callID {
                decoded = try CoveOps.clientCreatePairing.decodeResult(result)
            }
        }
        #expect(
            decoded
                == ClientCreatePairingResult(
                    code: "cvt_one_time",
                    link: expectedLink,
                    expiresAt: expiresAt
                )
        )

        // Verify deterministic timeout with injected clock (zero real sleeps).
        let (slowID, _) = try engine.call(
            CoveOps.domainRename,
            DomainRenameParams(name: "Slow")
        )
        #expect(engine.tick(nowMs: 4_999).isEmpty)
        let expired = engine.tick(nowMs: 5_000)
        #expect(expired == [.timedOut(id: slowID)])
    }

    @Test func topicWatchValidatesSequenceDeduplicatesAndResetsOnGap() throws {
        var tracker = TopicWatchTracker()
        let sessionsKey = TopicKey(topic: .sessions)
        let sub = tracker.register(sessionsKey, after: nil)
        #expect(sub.topic == .sessions)

        let resets = tracker.applyWatchResult(
            WatchResult(subscriptions: [
                WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 1, seq: 10), reset: false)
            ])
        )
        #expect(resets.isEmpty)

        // Exact next seq (11) applies cleanly.
        let change11 = ChangedParams.sessions(
            ChangedParams.Sessions(cursor: Cursor(epoch: 1, seq: 11), removes: ["s1"]))
        #expect(tracker.receive(change11) == .apply(change11))
        #expect(tracker.cursor(for: sessionsKey) == Cursor(epoch: 1, seq: 11))

        // Duplicate seq (11) is dropped.
        #expect(tracker.receive(change11) == .duplicate)

        // Gap seq (13) triggers reset and clears cursor.
        let change13 = ChangedParams.sessions(
            ChangedParams.Sessions(cursor: Cursor(epoch: 1, seq: 13), removes: ["s2"]))
        #expect(tracker.receive(change13) == .needsReset(sessionsKey))
        #expect(tracker.cursor(for: sessionsKey) == nil)

        // Epoch jump also triggers reset.
        tracker.setCursor(Cursor(epoch: 1, seq: 15), for: sessionsKey)
        let epoch2 = ChangedParams.sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 1)))
        #expect(tracker.receive(epoch2) == .needsReset(sessionsKey))

        // Non-replay topic (`device_resources`) applies even across arbitrary sequence jumps.
        let resKey = TopicKey(topic: .deviceResources)
        let resSub = tracker.register(resKey, live: true)
        #expect(resSub.live == true)
        let sampleRes = Resources(
            cpu: Resources.Cpu(perCore: [20.0], load: [0.5, 0.4, 0.3]),
            memory: Resources.Memory(usedBytes: 4_000, totalBytes: 8_000),
            disk: Resources.Disk(usedBytes: 5_000, totalBytes: 10_000, freeBytes: 5_000),
            uptimeS: 100,
            sampledAt: Timestamp(rawValue: "2026-12-07T00:00:00Z")
        )
        let resChange = ChangedParams.deviceResources(
            ChangedParams.DeviceResources(cursor: Cursor(epoch: 1, seq: 99), value: ["dev-1": sampleRes])
        )
        #expect(tracker.receive(resChange) == .apply(resChange))

        // Unknown topic from a newer hub is ignored safely.
        #expect(tracker.receive(.unknown(.object(["topic": .string("future_topic")]))) == .ignoredUnknown)
    }

    @Test func extensionNotificationsRouteCleanly() {
        var engine = DomainEngine(domainID: "hub-1", clientVersion: "0.1.0")

        let fsOut = engine.receive(
            notificationFrame(
                method: CoveNotifications.fsChanged.name,
                params: .object(["watch": .string("w-1"), "paths": .array([.string("README.md")])])
            )
        )
        #expect(fsOut == [.fsChanged(FsChangedParams(watch: "w-1", paths: ["README.md"]))])

        let hintOut = engine.receive(
            notificationFrame(
                method: CoveNotifications.agentLoginHinted.name,
                params: .object([
                    "session": .string("setup-1"),
                    "kind": .string("device_code"),
                    "code": .string("ABCD-1234"),
                ])
            )
        )
        #expect(
            hintOut == [
                .agentLoginHinted(
                    AgentLoginHintedParams(session: "setup-1", kind: .deviceCode, url: nil, code: "ABCD-1234")
                )
            ]
        )
    }

    @Test func domainClientDrivesFullHandshakeTypedCallAndClosingOverFakeTransport() async throws {
        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let domain = DomainRecord(id: "hub-1", name: "Workshop", addresses: ["studio.local:47600"], fingerprint: fp)
        let connection = FakeWebSocketConnection()
        let transport = FakeWebSocketTransport(connection: connection)

        let collector = EventCollector()
        let client = DomainClient(
            domain: domain,
            credential: DomainCredential(token: "cvc_test"),
            clientVersion: "0.1.0",
            transport: transport,
            liveness: ConnectionLivenessPolicy(pingIntervalMs: 0),
            sleepMs: { _ in },
            onEvent: { event in
                await collector.append(event)
            }
        )

        await client.connectOnce()
        connection.yield(.opened)
        let initFrame = await connection.nextSentFrame()
        let captured = await transport.capturedConnectInfo()
        #expect(captured.url?.absoluteString == "wss://studio.local:47600/abp")
        #expect(captured.token == "cvc_test")

        let initReqID = try #require(decodeRequestID(from: initFrame))
        connection.yield(.binary(rpcSuccessFrame(id: initReqID, result: sampleInitializeResult())))

        let helloFrame = await connection.nextSentFrame()
        let helloReqID = try #require(decodeRequestID(from: helloFrame))
        connection.yield(.binary(rpcSuccessFrame(id: helloReqID, result: sampleHelloResult())))

        await collector.waitForState(.connected)
        #expect(await client.connectionState == .connected)

        // Issue a typed generated CoveOps call over the live DomainClient.
        let expectedTarget = ConnectTarget(hubID: "hub-1", addrs: ["studio.local:47600"], fingerprint: fp.base64)
        let expectedLink = ConnectLink.format(expectedTarget)
        let pairingTask = Task {
            try await client.call(
                CoveOps.clientCreatePairing,
                ClientCreatePairingParams(requestID: "req-2"),
                timeoutMs: 0
            )
        }
        let infoFrame = await connection.nextSentFrame()
        let infoReqID = try #require(decodeRequestID(from: infoFrame))
        connection.yield(
            .binary(
                rpcSuccessFrame(
                    id: infoReqID,
                    result: .object([
                        "code": .string("cvt_one_time"),
                        "link": .string(expectedLink),
                        "expires_at": .string("2026-12-07T00:10:00Z"),
                    ])
                )
            )
        )
        let pairingResult = try await pairingTask.value
        #expect(pairingResult.code == "cvt_one_time")
        #expect(ConnectLink.parse(pairingResult.link) == .valid(expectedTarget))

        // Closing with credential_revoked transitions straight to credentialRevoked without reconnecting.
        connection.yield(
            .binary(
                notificationFrame(
                    method: CoveNotifications.connectionClosing.name,
                    params: .object(["reason": .string("credential_revoked")])
                )
            )
        )
        connection.yield(.closed(.normal))
        connection.finish()

        await collector.waitForState(.credentialRevoked)
        #expect(await client.connectionState == .credentialRevoked)
    }

    // MARK: Frame Helpers

    private func firstRequestID(in outputs: [DomainEngineOutput]) -> RequestID? {
        for output in outputs {
            if case .send(_, let id) = output, let id {
                return id
            }
        }
        return nil
    }

    private func decodeRequestID(from wireBytes: Data) -> RequestID? {
        var decoder = FrameDecoder()
        let (frames, _) = decoder.push(wireBytes)
        guard let frame = frames.first,
            let packet = try? RPCPacket(parsing: frame.payload),
            case .single(.request(let id, _, _)) = packet
        else {
            return nil
        }
        return id
    }

    private func rpcSuccessFrame(id: RequestID, result: JSONValue) -> Data {
        let msg = RPCMessage.response(id: id, outcome: .success(result))
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    private func rpcErrorFrame(id: RequestID, code: Int, message: String, data: JSONValue?) -> Data {
        let msg = RPCMessage.response(id: id, outcome: .failure(RPCError(code: code, message: message, data: data)))
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    private func notificationFrame(method: String, params: JSONValue?) -> Data {
        let msg = RPCMessage.notification(method: method, params: params)
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    private func sampleInitializeResult() -> JSONValue {
        let result = InitializeResult(
            protocolVersion: AgentBridgeKit.protocolVersion,
            server: ServerInfo(name: "cove-hub", version: "0.1.0"),
            capabilities: Capabilities(),
            connection: InitializeResult.Connection(id: "conn-1"),
            limits: Limits(
                maxFramePayload: 4_194_304,
                maxInputBytes: 65_536,
                pingIntervalMs: 30_000,
                pingTimeoutMs: 10_000,
                maxExtBytes: 65_536
            )
        )
        return (try? JSONValue(encoding: result)) ?? .object([:])
    }

    private func sampleHelloResult() -> JSONValue {
        .object([
            "api": .number(Double(CoveAPI.version)),
            "hub": .object(["id": .string("hub-1"), "name": .string("Workshop"), "version": .string("0.1.0")]),
            "client": .object(["id": .string("cli-1"), "device": .string("dev-ios-1")]),
            "modules": .array([.string("push")]),
            "server_time": .string("2026-12-07T00:00:00Z"),
            "constants": .object([
                "resource_warn_percent": .number(70),
                "resource_critical_percent": .number(90),
                "attachment_max_bytes": .number(524_288_000),
                "max_attachments_per_message": .number(10),
                "photo_max_long_edge_px": .number(2_048),
                "page_default_limit": .number(50),
                "page_max_limit": .number(200),
                "fs_edit_max_bytes": .number(1_048_576),
            ]),
        ])
    }

}

private actor EventCollector {
    private var states: [DomainConnectionState] = []
    private var stateWaiters: [(target: DomainConnectionState, continuation: CheckedContinuation<Void, Never>)] = []

    func append(_ event: DomainClientEvent) {
        guard case .stateChanged(let state) = event else { return }
        states.append(state)
        var remaining: [(target: DomainConnectionState, continuation: CheckedContinuation<Void, Never>)] = []
        for waiter in stateWaiters {
            if waiter.target == state {
                waiter.continuation.resume()
            } else {
                remaining.append(waiter)
            }
        }
        stateWaiters = remaining
    }

    func waitForState(_ target: DomainConnectionState) async {
        if states.contains(target) {
            return
        }
        await withCheckedContinuation { continuation in
            stateWaiters.append((target: target, continuation: continuation))
        }
    }
}

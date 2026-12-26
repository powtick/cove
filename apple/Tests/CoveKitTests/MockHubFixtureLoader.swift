import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Decoded subset of `tools/mock-hub/fixtures/default.json` used across offline CoveKit tests.
struct MockHubFixture: Decodable, Sendable {
    var hello: HelloResult
    let domain: Domain
    let devices: [Device]
    let hosts: [HostInfo]
    let workspaces: [CoveWorkspace]
    let sessions: [CoveSession]
    let abpSnapshots: [String: SessionSnapshot]
    let providers: [Provider]
    let modelMenus: [String: [ModelMenuResult]]
    let tasks: [CoveTask]
    let plugins: [Plugin]

    private enum CodingKeys: String, CodingKey {
        case hello
        case domain
        case devices
        case hosts
        case workspaces
        case sessions
        case abpSnapshots = "abp_snapshots"
        case providers
        case modelMenus = "model_menus"
        case tasks
        case plugins
    }

    static func loadDefault(filePath: String = #filePath) throws -> MockHubFixture {
        let repoRoot = URL(fileURLWithPath: filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fixtureURL = repoRoot.appendingPathComponent("tools/mock-hub/fixtures/default.json")
        let data = try Data(contentsOf: fixtureURL)
        return try JSONDecoder().decode(MockHubFixture.self, from: data)
    }

    func makeDomainRecord() throws -> DomainRecord {
        let fingerprint = try #require(Fingerprint(strictBase64: domain.fingerprint))
        return DomainRecord(
            id: domain.hubID,
            name: domain.name,
            addresses: domain.addrs,
            fingerprint: fingerprint,
            clientID: hello.client.id,
            deviceID: hello.client.device
        )
    }

    func makeInitializeResultJSON() throws -> JSONValue {
        let result = InitializeResult(
            protocolVersion: AgentBridgeKit.protocolVersion,
            server: ServerInfo(name: "cove-mock-hub", version: hello.hub.version),
            capabilities: Capabilities(),
            connection: InitializeResult.Connection(id: "conn-\(hello.client.id)"),
            limits: Limits(
                maxFramePayload: 4_194_304,
                maxInputBytes: 65_536,
                pingIntervalMs: 30_000,
                pingTimeoutMs: 10_000,
                maxExtBytes: 65_536
            )
        )
        return try JSONValue(encoding: result)
    }

    func makeHelloResultJSON(api: Int? = nil) throws -> JSONValue {
        var value = hello
        if let api {
            value.api = api
        }
        return try JSONValue(encoding: value)
    }
}

extension AppCoordinator {
    /// Test seam: attach a fixture domain with an already-issued bearer token, bypassing pairing HTTP.
    @MainActor
    func attachFixtureDomain(_ record: DomainRecord, token: String) async throws {
        let credential = DomainCredential(token: token)
        try await domainStore.upsert(record, credential: credential)
        await attachDomain(record, credential: credential)
    }
}

/// Decoded outgoing RPC request captured from a scripted WebSocket connection.
struct DecodedRPCRequest: Sendable {
    let id: RequestID
    let method: String
    let params: JSONValue?
}

/// Wire frame encoding/decoding helpers matching ABP / mock-hub framing.
enum WireFrameCodec {
    static func decodeRequest(from wireBytes: Data) -> DecodedRPCRequest? {
        var decoder = FrameDecoder()
        let (frames, _) = decoder.push(wireBytes)
        guard let frame = frames.first,
            let packet = try? RPCPacket(parsing: frame.payload),
            case .single(.request(let id, let method, let params)) = packet
        else {
            return nil
        }
        return DecodedRPCRequest(id: id, method: method, params: params)
    }

    static func rpcSuccess(id: RequestID, result: JSONValue) -> Data {
        let msg = RPCMessage.response(id: id, outcome: .success(result))
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    static func rpcSuccess<T: Encodable>(id: RequestID, encodable: T) throws -> Data {
        rpcSuccess(id: id, result: try JSONValue(encoding: encodable))
    }

    static func rpcError(id: RequestID, code: Int, message: String, data: JSONValue?) -> Data {
        let msg = RPCMessage.response(id: id, outcome: .failure(RPCError(code: code, message: message, data: data)))
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    static func notification(method: String, params: JSONValue?) -> Data {
        let msg = RPCMessage.notification(method: method, params: params)
        return Frame(kind: .rpc, payload: msg.encoded).encoded
    }

    static func changedNotification(_ params: ChangedParams) throws -> Data {
        notification(method: CoveNotifications.changed.name, params: try JSONValue(encoding: params))
    }
}

/// Deterministic WebSocket connection whose `close()` mirrors `URLSessionWebSocketConnection.close()`
/// by yielding `.closed(.normal)` before finishing the event stream.
actor ScriptedWebSocketConnection: WebSocketConnection {
    nonisolated let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private var unreadFrames: [Data] = []
    private var frameWaiters: [CheckedContinuation<Data, Never>] = []
    private var sendError: (any Error)?
    private(set) var isClosed = false
    private var isTerminated = false
    private var terminationWaiters: [CheckedContinuation<Void, Never>] = []

    init() {
        let (stream, continuation) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.continuation = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.markTerminated() }
        }
    }

    private func markTerminated() {
        isTerminated = true
        let waiters = terminationWaiters
        terminationWaiters.removeAll()
        for waiter in waiters {
            waiter.resume()
        }
    }

    /// Deterministically awaits completion of the consumer's `for await` receive loop on `events`.
    func waitUntilTerminated() async {
        if isTerminated { return }
        await withCheckedContinuation { waiter in
            terminationWaiters.append(waiter)
        }
    }

    func setSendError(_ error: (any Error)?) {
        sendError = error
    }

    func send(_ data: Data) async throws {
        if let sendError {
            throw sendError
        }
        if !frameWaiters.isEmpty {
            let waiter = frameWaiters.removeFirst()
            waiter.resume(returning: data)
        } else {
            unreadFrames.append(data)
        }
    }

    func close(code: Int, reason: String?) async {
        guard !isClosed else { return }
        isClosed = true
        continuation.yield(.closed(.normal))
        continuation.finish()
    }

    nonisolated func yield(_ event: TransportEvent) {
        continuation.yield(event)
    }

    nonisolated func finish() {
        continuation.finish()
    }

    func nextSentFrame() async -> Data {
        if !unreadFrames.isEmpty {
            return unreadFrames.removeFirst()
        }
        return await withCheckedContinuation { waiter in
            frameWaiters.append(waiter)
        }
    }

    func nextRequest() async throws -> DecodedRPCRequest {
        let frame = await nextSentFrame()
        return try #require(WireFrameCodec.decodeRequest(from: frame))
    }

    /// Drives the standard `initialize` -> `_cove/hello` handshake using fixture payloads.
    func completeHandshake(fixture: MockHubFixture, api: Int? = nil) async throws {
        yield(.opened)
        let initReq = try await nextRequest()
        #expect(initReq.method == "initialize")
        yield(.binary(WireFrameCodec.rpcSuccess(id: initReq.id, result: try fixture.makeInitializeResultJSON())))

        let helloReq = try await nextRequest()
        #expect(helloReq.method == CoveOps.hello.name)
        yield(.binary(WireFrameCodec.rpcSuccess(id: helloReq.id, result: try fixture.makeHelloResultJSON(api: api))))
    }
}

/// WebSocketTransport that hands out a scripted sequence of ``ScriptedWebSocketConnection`` instances.
actor SequencedWebSocketTransport: WebSocketTransport {
    private var queue: [ScriptedWebSocketConnection]
    private var dialCount = 0
    private var dialWaiters: [(target: Int, continuation: CheckedContinuation<Void, Never>)] = []

    init(connections: [ScriptedWebSocketConnection]) {
        self.queue = connections
    }

    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        dialCount += 1
        var remaining: [(target: Int, continuation: CheckedContinuation<Void, Never>)] = []
        for waiter in dialWaiters {
            if dialCount >= waiter.target {
                waiter.continuation.resume()
            } else {
                remaining.append(waiter)
            }
        }
        dialWaiters = remaining

        guard !queue.isEmpty else {
            throw ConnectionFailure.network("No scripted connection left")
        }
        return queue.removeFirst()
    }

    func waitForDialCount(_ target: Int) async {
        if dialCount >= target { return }
        await withCheckedContinuation { continuation in
            dialWaiters.append((target: target, continuation: continuation))
        }
    }

    func currentDialCount() -> Int {
        dialCount
    }
}

/// Deterministic, cancellation-aware delay controller (zero real wall-clock waits).
actor ControllableDelayGate {
    private var recordedDelays: [Int] = []
    private var pendingGates: [(id: UUID, ms: Int, continuation: CheckedContinuation<Void, any Error>)] = []
    private var gateCallWaiters: [(target: Int, continuation: CheckedContinuation<Void, Never>)] = []
    private var pendingMsWaiters: [(ms: Int, continuation: CheckedContinuation<Void, Never>)] = []

    func wait(ms: Int) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                recordedDelays.append(ms)
                pendingGates.append((id: id, ms: ms, continuation: continuation))
                var remaining: [(target: Int, continuation: CheckedContinuation<Void, Never>)] = []
                for waiter in gateCallWaiters {
                    if recordedDelays.count >= waiter.target {
                        waiter.continuation.resume()
                    } else {
                        remaining.append(waiter)
                    }
                }
                gateCallWaiters = remaining
                var remainingMs: [(ms: Int, continuation: CheckedContinuation<Void, Never>)] = []
                for waiter in pendingMsWaiters {
                    if waiter.ms == ms {
                        waiter.continuation.resume()
                    } else {
                        remainingMs.append(waiter)
                    }
                }
                pendingMsWaiters = remainingMs
            }
        } onCancel: {
            Task { await self.cancelGate(id: id) }
        }
    }

    func waitForDelayCall(count target: Int = 1) async -> [Int] {
        if recordedDelays.count >= target {
            return recordedDelays
        }
        await withCheckedContinuation { continuation in
            gateCallWaiters.append((target: target, continuation: continuation))
        }
        return recordedDelays
    }

    func waitForPendingDelay(ms targetMs: Int) async {
        if pendingGates.contains(where: { $0.ms == targetMs }) {
            return
        }
        await withCheckedContinuation { continuation in
            pendingMsWaiters.append((ms: targetMs, continuation: continuation))
        }
    }

    func resumeNext() {
        guard !pendingGates.isEmpty else { return }
        let entry = pendingGates.removeFirst()
        entry.continuation.resume()
    }

    @discardableResult
    func resumeFirst(ms targetMs: Int) -> Bool {
        guard let index = pendingGates.firstIndex(where: { $0.ms == targetMs }) else { return false }
        let entry = pendingGates.remove(at: index)
        entry.continuation.resume()
        return true
    }

    func delays() -> [Int] {
        recordedDelays
    }

    private func cancelGate(id: UUID) {
        if let index = pendingGates.firstIndex(where: { $0.id == id }) {
            let entry = pendingGates.remove(at: index)
            entry.continuation.resume(throwing: CancellationError())
        }
    }
}

/// Scripted HTTPTransport for offline `/abp` 401 probe testing.
actor ScriptedHTTPTransport: HTTPTransport {
    private let responder: @Sendable (HTTPRequest, String, Fingerprint) async throws -> HTTPResponse
    private var requests: [(request: HTTPRequest, address: String)] = []

    init(responder: @escaping @Sendable (HTTPRequest, String, Fingerprint) async throws -> HTTPResponse) {
        self.responder = responder
    }

    func send(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        requests.append((request, address))
        return try await responder(request, address, pinnedFingerprint)
    }

    func capturedRequests() -> [(request: HTTPRequest, address: String)] {
        requests
    }
}

/// Event recorder supporting deterministic state/event waits without polling.
actor RuntimeEventRecorder {
    private var states: [DomainConnectionState] = []
    private var stateWaiters: [(target: DomainConnectionState, continuation: CheckedContinuation<Void, Never>)] = []
    private var syncedSessions: Set<String> = []
    private var syncedWaiters: [(session: String, continuation: CheckedContinuation<Void, Never>)] = []
    private var protocolErrors: [String] = []

    func record(_ event: DomainClientEvent) {
        switch event {
        case .stateChanged(let state):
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

        case .abpEvent(.synced(let session)):
            syncedSessions.insert(session)
            var remaining: [(session: String, continuation: CheckedContinuation<Void, Never>)] = []
            for waiter in syncedWaiters {
                if waiter.session == session {
                    waiter.continuation.resume()
                } else {
                    remaining.append(waiter)
                }
            }
            syncedWaiters = remaining

        case .abpEvent(.protocolError(let detail)):
            protocolErrors.append(detail)

        default:
            break
        }
    }

    func waitForState(_ target: DomainConnectionState) async {
        if states.contains(target) { return }
        await withCheckedContinuation { continuation in
            stateWaiters.append((target: target, continuation: continuation))
        }
    }

    func waitForSynced(session: String) async {
        if syncedSessions.contains(session) { return }
        await withCheckedContinuation { continuation in
            syncedWaiters.append((session: session, continuation: continuation))
        }
    }

    func allStates() -> [DomainConnectionState] {
        states
    }

    func resetStates() {
        states.removeAll()
    }

    func allProtocolErrors() -> [String] {
        protocolErrors
    }
}

import AgentBridgeKit
import CoveKit
import Foundation

/// For coordinator tests that never connect to a hub.
struct IdleWebSocketTransport: WebSocketTransport {
    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        throw HubAuthError.unreachable("unused in test")
    }
}

/// Immutable stream continuation + actor-isolated mock server; thread-safe across Sendable boundaries.
private final class CoordinatorMockConnection: WebSocketConnection, @unchecked Sendable {
    let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private let server: CoordinatorMockServer

    init(server: CoordinatorMockServer) {
        let (stream, cont) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.continuation = cont
        self.server = server
        cont.yield(.opened)
    }

    func send(_ data: Data) async throws {
        let replies = await server.handle(data)
        for frame in replies {
            continuation.yield(.binary(frame))
        }
    }

    func pushServerFrame(_ data: Data) {
        continuation.yield(.binary(data))
    }

    func close(code: Int, reason: String?) async {
        continuation.yield(.closed(.normal))
        continuation.finish()
    }
}

actor CoordinatorMockServer {
    let fixture: MockHubFixture
    private var hello: HelloResult
    var watchedTopics: [String] = []
    var hostsListCallCount = 0
    var archivedPagesServed = 0
    var sessionCreateCallCount = 0
    var sessionResumeCallCount = 0
    var resumeService: JSONValue?
    var resumeConfig: JSONValue?
    var requestGetCallCount = 0
    var returnUnknownOnCreate = false
    var returnUnknownOnResume = false
    var requestGetSequence: [RequestGetResult] = []
    private struct ReplyKey: Hashable {
        let method: String
        let provider: String?
    }
    private var replies: [ReplyKey: [Result<JSONValue, RPCError>]] = [:]
    private(set) var calls: [String: [JSONValue]] = [:]

    func reply(_ method: String, for provider: String? = nil, with value: some Encodable & Sendable) throws {
        let key = ReplyKey(method: method, provider: provider)
        replies[key, default: []].append(.success(try JSONValue(encoding: value)))
    }

    func reject(
        _ method: String, for provider: String? = nil, name: String, reason: String? = nil, more: JSONObject = [:]
    ) {
        let key = ReplyKey(method: method, provider: provider)
        var data = more
        data["name"] = .string(name)
        data["reason"] = reason.map(JSONValue.string)
        replies[key, default: []].append(
            .failure(RPCError(code: -32004, message: "private", data: .object(data))))
    }

    func reject(_ method: String, with data: CoveErrorData) throws {
        let key = ReplyKey(method: method, provider: nil)
        replies[key, default: []].append(
            .failure(RPCError(code: -32004, message: data.message ?? "private", data: try JSONValue(encoding: data))))
    }

    private var holdMenuAfter: String?
    private var menuReply: Data?
    var menuPagePaused: Bool { menuReply != nil }

    func pauseMenuPage(after cursor: String) { holdMenuAfter = cursor }

    func releaseMenuPage() {
        if let menuReply { activeConnection?.pushServerFrame(menuReply) }
        menuReply = nil
    }

    private var holdPrompt = false
    private var promptReply: Data?

    func pausePrompt() { holdPrompt = true }

    private var nextSwitch: PendingSwitch?
    func stampNextPrompt(_ target: PendingSwitch) { nextSwitch = target }

    func acceptPrompt() {
        holdPrompt = false
        if let promptReply { activeConnection?.pushServerFrame(promptReply) }
        promptReply = nil
    }

    private var pausedMethod: String?
    private var pausedFrames: [Data] = []

    func pauseReply(to method: String) { pausedMethod = method }

    func releaseReply() {
        for frame in pausedFrames { activeConnection?.pushServerFrame(frame) }
        pausedFrames = []
    }

    private var decoder = FrameDecoder()
    private var activeConnection: CoordinatorMockConnection?

    init(fixture: MockHubFixture) {
        self.fixture = fixture
        hello = fixture.hello
    }

    fileprivate func registerConnection(_ connection: CoordinatorMockConnection) {
        activeConnection = connection
    }

    /// The hub starts again with these modules on.
    func restart(with modules: [HubModule]) {
        hello.modules = modules
        watchedTopics = []
    }

    func setUnknownOnCreate(_ enabled: Bool, sequence: [RequestGetResult]) {
        returnUnknownOnCreate = enabled
        requestGetSequence = sequence
    }

    func setUnknownOnResume(_ enabled: Bool, sequence: [RequestGetResult]) {
        returnUnknownOnResume = enabled
        requestGetSequence = sequence
    }

    func pushHostChanged(_ host: HostInfo) throws {
        let frame = WireFrameCodec.notification(
            method: "hosts/changed",
            params: try JSONValue(encoding: HostsChangedParams(host: host))
        )
        activeConnection?.pushServerFrame(frame)
    }

    func pushEvent(_ event: EventEnvelope) throws {
        activeConnection?.pushServerFrame(
            WireFrameCodec.notification(method: "session/event", params: try JSONValue(encoding: event)))
    }

    func pushClosing(reason: String) {
        let frame = WireFrameCodec.notification(
            method: "_cove/connection/closing",
            params: .object(["reason": .string(reason)])
        )
        activeConnection?.pushServerFrame(frame)
    }

    func handle(_ bytes: Data) -> [Data] {
        let (frames, _) = decoder.push(bytes)
        var out: [Data] = []
        for frame in frames where frame.kind == .rpc {
            guard let packet = try? RPCPacket(parsing: frame.payload),
                case .single(.request(let id, let method, let params)) = packet
            else {
                continue
            }
            let response = respond(id: id, method: method, params: params ?? .object([:]))
            if method == pausedMethod {
                pausedMethod = nil
                pausedFrames = response
            } else {
                out.append(contentsOf: response)
            }
        }
        return out
    }

    private func ok<T: Encodable>(_ id: RequestID, _ value: T) -> Data {
        (try? WireFrameCodec.rpcSuccess(id: id, encodable: value))
            ?? Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .success(.object([:]))).encoded).encoded
    }

    private func err(_ id: RequestID, code: Int = -32004, name: String, message: String, extra: JSONObject = [:])
        -> Data
    {
        var data = extra
        data["name"] = .string(name)
        let rpcErr = RPCError(code: code, message: message, data: .object(data))
        return Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .failure(rpcErr)).encoded).encoded
    }

    private func respond(id: RequestID, method: String, params: JSONValue) -> [Data] {
        calls[method, default: []].append(params)
        if method == "session/prompt", let target = nextSwitch, let inputID = params["input_id"]?.stringValue {
            nextSwitch = nil
            let change = ServiceSwitchReceipt(
                id: "switch-1", at: .init(rawValue: "2026-12-07T01:55:00.000Z"),
                inputID: inputID, target: target, outcome: .switched)
            let stamp = try? JSONValue(encoding: change)
            let reply = ok(
                id,
                InputReceipt(
                    inputID: inputID, state: .delivered, replayed: false,
                    ext: ["_cove": .object(["service_switch": stamp ?? .null])]))
            if !holdPrompt { return [reply] }
            promptReply = reply
            return []
        }
        let isMenu = method == CoveOps.modelMenu.name
        let key = ReplyKey(method: method, provider: isMenu ? params["provider"]?.stringValue : nil)
        if var queued = replies[key], !queued.isEmpty {
            let result = queued.removeFirst()
            replies[key] = queued
            switch result {
            case .success(let value):
                let reply = ok(id, value)
                if isMenu, let cursor = holdMenuAfter, params["after"] == .string(cursor) {
                    menuReply = reply
                    holdMenuAfter = nil
                    return []
                }
                return [reply]
            case .failure(let error):
                return [
                    Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .failure(error)).encoded).encoded
                ]
            }
        }
        let cursor = Cursor(epoch: 1, seq: 1)
        switch method {
        case "initialize":
            let initRes = InitializeResult(
                protocolVersion: AgentBridgeKit.protocolVersion,
                server: ServerInfo(name: "mock", version: "0.1.0"),
                capabilities: Capabilities(),
                connection: InitializeResult.Connection(id: "conn-1"),
                limits: Limits(
                    maxFramePayload: 16 * 1024 * 1024,
                    maxInputBytes: 256 * 1024,
                    pingIntervalMs: 25_000,
                    pingTimeoutMs: 60_000,
                    maxExtBytes: 16 * 1024
                )
            )
            return [ok(id, initRes)]

        case CoveOps.hello.name:
            return [ok(id, hello)]

        case "hosts/list":
            hostsListCallCount += 1
            return [ok(id, HostsListResult(hosts: fixture.hosts))]

        case CoveOps.domainGet.name:
            return [ok(id, DomainGetResult(domain: fixture.domain, cursor: cursor))]

        case CoveOps.deviceList.name:
            return [ok(id, DeviceListResult(items: fixture.devices, cursor: cursor))]

        case CoveOps.worktreeList.name:
            return [ok(id, WorktreeListResult(items: fixture.workspaces, cursor: cursor))]

        case CoveOps.sessionList.name:
            let archivedOnly = params["archived"]?.boolValue ?? false
            let after = params["after"]?.stringValue
            let filtered = fixture.sessions.filter { ($0.archivedAt != nil) == archivedOnly }
            if archivedOnly && filtered.count >= 2 {
                archivedPagesServed += 1
                guard after == nil else {
                    let rest = Array(filtered.dropFirst(1))
                    return [ok(id, SessionListResult(items: rest, next: nil, cursor: nil))]
                }
                let firstPage = Array(filtered.prefix(1))
                return [ok(id, SessionListResult(items: firstPage, next: "archived-page-2", cursor: cursor))]
            }
            if archivedOnly {
                archivedPagesServed += 1
            }
            return [ok(id, SessionListResult(items: filtered, cursor: after == nil ? cursor : nil))]

        case CoveOps.providerList.name:
            return [ok(id, ProviderListResult(items: fixture.providers, cursor: cursor))]

        case CoveOps.taskList.name:
            return [ok(id, TaskListResult(items: fixture.tasks, cursor: cursor))]

        case CoveOps.pluginList.name:
            return [ok(id, PluginListResult(items: fixture.plugins, cursor: cursor))]

        case CoveOps.watch.name:
            if case .array(let subs) = params["subscriptions"] {
                let topics = subs.compactMap { $0["topic"]?.stringValue }
                // Like the hub: one topic of a module that is off refuses the whole request.
                let module = topics.compactMap { CoveTopic(rawValue: $0)?.module }
                    .first { !hello.modules.contains($0) }
                if let module {
                    return [
                        err(
                            id, name: CoveErrorName.moduleDisabled.rawValue, message: "off",
                            extra: ["module": .string(module.rawValue)])
                    ]
                }
                watchedTopics += topics
            }
            return [ok(id, WatchResult(subscriptions: []))]

        case CoveOps.repoRemove.name:
            if params["workspace"]?.stringValue == "busy" {
                return [
                    err(
                        id, name: CoveErrorName.repoHasSessions.rawValue, message: "busy",
                        extra: ["sessions": .number(2)])
                ]
            }
            if params == .object(["workspace": .string("empty")]) { return [ok(id, Empty())] }
            return [err(id, name: CoveErrorName.hostUnreachable.rawValue, message: "offline")]

        case CoveOps.sessionCreate.name:
            sessionCreateCallCount += 1
            if returnUnknownOnCreate {
                let reqID = params["request_id"]?.stringValue ?? "req-unknown-create"
                return [
                    err(
                        id,
                        code: -32009,
                        name: CoveErrorName.resultUnknown.rawValue,
                        message: "Node disconnected before confirming",
                        extra: ["request_id": .string(reqID), "retryable": .bool(false)]
                    )
                ]
            }
            return [ok(id, Empty())]

        case CoveOps.sessionResumePreview.name:
            return [err(id, name: CoveErrorName.notResumable.rawValue, message: "Cannot resume")]

        case CoveOps.sessionResume.name:
            sessionResumeCallCount += 1
            resumeService = params["service"]
            resumeConfig = params["config"]
            if returnUnknownOnResume {
                let reqID = params["request_id"]?.stringValue ?? "req-unknown-resume"
                return [
                    err(
                        id,
                        code: -32009,
                        name: CoveErrorName.resultUnknown.rawValue,
                        message: "Node disconnected before confirming",
                        extra: ["request_id": .string(reqID), "retryable": .bool(false)]
                    )
                ]
            }
            guard let key = params["session"]?.stringValue, let snapshot = fixture.abpSnapshots[key] else {
                return [err(id, name: CoveErrorName.notFound.rawValue, message: "Unknown session")]
            }
            return [ok(id, SessionResumeResult(session: snapshot.session))]

        case CoveOps.requestGet.name:
            requestGetCallCount += 1
            if !requestGetSequence.isEmpty {
                let next = requestGetSequence.removeFirst()
                return [ok(id, next)]
            }
            return [ok(id, RequestGetResult(state: .unknown, op: CoveOps.sessionCreate.name))]

        default:
            return [ok(id, Empty())]
        }
    }
}

struct CoordinatorMockTransport: WebSocketTransport {
    let server: CoordinatorMockServer
    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        let conn = CoordinatorMockConnection(server: server)
        await server.registerConnection(conn)
        return conn
    }
}

/// Serves `GET /auth/info` and `POST /auth/pair` for coordinator pairing tests, recording what was sent.
actor PairingHTTPTransport: HTTPTransport {
    private var hubID: String
    private var domainName: String
    private let pairing: PostAuthPairResponse
    private var setupDone = true
    private var minIOS = "0.0.0"
    private var fingerprintMismatch = false
    private var pairStatus: Int?
    private var pairErrorName: String?
    private var pairRetryAfter: Int?
    private var sent: [String] = []
    private var pairBodies: [PostAuthPairRequest] = []
    private var paired: (@Sendable () -> Void)?

    init(hello: HelloResult, domainName: String, credential: String) {
        self.hubID = hello.hub.id
        self.domainName = domainName
        // Pair and the following hello come from the same hub and describe the same client.
        self.pairing = PostAuthPairResponse(
            credential: credential, clientID: hello.client.id, deviceID: hello.client.device)
    }

    func setProbe(
        hubID: String? = nil, setupDone: Bool? = nil, minIOS: String? = nil,
        fingerprintMismatch: Bool? = nil
    ) {
        if let hubID { self.hubID = hubID }
        if let setupDone { self.setupDone = setupDone }
        if let minIOS { self.minIOS = minIOS }
        if let fingerprintMismatch { self.fingerprintMismatch = fingerprintMismatch }
    }

    func setPairError(status: Int, name: String, retryAfter: Int? = nil) {
        pairStatus = status
        pairErrorName = name
        pairRetryAfter = retryAfter
    }

    func reset() {
        sent = []
        pairStatus = nil
        pairErrorName = nil
        pairRetryAfter = nil
        pairBodies = []
    }

    /// Runs as the code is exchanged, before the client has the answer.
    func onPair(_ action: @escaping @Sendable () -> Void) { paired = action }

    func requests() -> [String] { sent }

    func lastPairBody() -> PostAuthPairRequest? { pairBodies.last }

    func send(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        sent.append("\(request.method) \(request.path)")
        if fingerprintMismatch { throw ConnectionFailure.fingerprintMismatch }
        switch (request.method, request.path) {
        case ("GET", "/auth/info"):
            let info = AuthInfo(
                hubID: hubID,
                domainName: domainName,
                hubVersion: "0.2.0",
                api: AuthInfo.Api(min: CoveAPI.version, max: CoveAPI.version),
                minClient: AuthInfo.MinClient(desktop: "0.0.0", ios: minIOS),
                setupDone: setupDone
            )
            return HTTPResponse(statusCode: 200, body: try JSONEncoder().encode(info))
        case ("POST", "/auth/pair"):
            if let body = request.body, let parsed = try? JSONDecoder().decode(PostAuthPairRequest.self, from: body) {
                pairBodies.append(parsed)
            }
            if let pairStatus, let pairErrorName {
                let body = PairErrorBody(
                    error: PairErrorBody.Detail(name: pairErrorName, retryable: false, retryAfterS: pairRetryAfter))
                return HTTPResponse(statusCode: pairStatus, body: try JSONEncoder().encode(body))
            }
            paired?()
            return HTTPResponse(statusCode: 200, body: try JSONEncoder().encode(pairing))
        default:
            return HTTPResponse(statusCode: 404, body: Data())
        }
    }
}

private struct PairErrorBody: Encodable {
    struct Detail: Encodable {
        let name: String
        let retryable: Bool
        let retryAfterS: Int?

        enum CodingKeys: String, CodingKey {
            case name, retryable
            case retryAfterS = "retry_after_s"
        }
    }

    let error: Detail
}

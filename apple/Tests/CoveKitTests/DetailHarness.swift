import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Deterministic in-memory mock hub transport speaking ABP + `_cove/*` binary frames for SessionDetailModel tests.
private final class SessionMockConnection: WebSocketConnection, @unchecked Sendable {
    // Immutable stream continuation + actor-isolated responder.
    let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private let responder: SessionMockServer

    init(responder: SessionMockServer) {
        let (stream, cont) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.continuation = cont
        self.responder = responder
        cont.yield(.opened)
    }

    func send(_ data: Data) async throws {
        let replies = await responder.handleWireBytes(data)
        for frame in replies {
            continuation.yield(.binary(frame))
        }
    }

    func close(code: Int, reason: String?) async {
        continuation.yield(.closed(.normal))
        continuation.finish()
    }
}

actor SessionMockServer {
    var pausedInput: PendingInput?
    private(set) var retries: [InputResumeParams] = []

    private var sequence = 3

    func pause(_ input: PendingInput?) {
        if pausedInput != input { sequence += 1 }
        pausedInput = input
    }

    private var switchPages: [SessionSwitchHistoryResult] = []
    private var messageStamp: Ext?
    private(set) var historyRequests: [JSONValue] = []
    func setHistory(_ pages: [SessionSwitchHistoryResult], stamp: Ext? = nil) {
        switchPages = pages
        messageStamp = stamp
    }

    var conversation: SessionSnapshot?
    /// The agent has taken the queued message just before it is steered or withdrawn.
    private var queueTaken = false
    func takeQueue() { queueTaken = true }
    var receivedMethods: [String] = []
    private(set) var rewindTargets: [String] = []
    private(set) var subscriptions: [SubscribeParams] = []
    private var withheldSubscription: AsyncStream<RequestID>.Continuation?
    func withholdNextSubscription() -> AsyncStream<RequestID> {
        let (stream, continuation) = AsyncStream<RequestID>.makeStream()
        withheldSubscription = continuation
        return stream
    }
    private var subscriptionErrors: [String] = []
    func rejectNextSubscription(_ name: String) { subscriptionErrors.append(name) }
    /// The `input_id` of every `session/prompt`, in the order they came, accepted or not.
    private(set) var promptInputIDs: [String] = []
    private(set) var receivedTerminalSubscription = false
    private var decoder = FrameDecoder()
    private let sessionID = "sess-1"
    private var refusals: [(name: String, retryable: Bool)] = []
    private(set) var deliveredPrompts: [String] = []

    func refusePrompt(_ name: String, retryable: Bool = true) {
        refusals.append((name, retryable))
    }

    private var rejectPrompts = false
    private var failAnswer = false
    private var rejectConfirmation = false
    func rejectHistoryConfirmations() { rejectConfirmation = true }
    private(set) var answers: [RespondParams] = []
    func failNextAnswer() { failAnswer = true }

    func setRejectPrompts(_ reject: Bool) {
        rejectPrompts = reject
    }

    private var promptArrival: AsyncStream<Void>.Continuation?
    private var heldPrompt: CheckedContinuation<Void, Never>?

    func holdNextPrompt() -> AsyncStream<Void> {
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        promptArrival = continuation
        return stream
    }

    func releasePrompt() {
        heldPrompt?.resume()
        heldPrompt = nil
    }

    func setConversation(_ snapshot: SessionSnapshot) {
        conversation = snapshot
    }

    func handleWireBytes(_ bytes: Data) async -> [Data] {
        let (frames, _) = decoder.push(bytes)
        var out: [Data] = []
        for frame in frames {
            guard frame.kind == .rpc,
                let packet = try? RPCPacket(parsing: frame.payload),
                case .single(.request(let id, let method, let params)) = packet
            else {
                continue
            }
            receivedMethods.append(method)
            if method == "session/prompt", let inputID = params?["input_id"]?.stringValue {
                promptInputIDs.append(inputID)
                if let arrival = promptArrival {
                    promptArrival = nil
                    await withCheckedContinuation { continuation in
                        heldPrompt = continuation
                        arrival.yield()
                        arrival.finish()
                    }
                }
            }
            out.append(contentsOf: dispatch(id: id, method: method, params: params ?? .object([:])))
        }
        return out
    }

    private func rpcOK(_ id: RequestID, _ value: JSONValue) -> Data {
        Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .success(value)).encoded).encoded
    }

    private func rpcErr(_ id: RequestID, code: Int, name: String, message: String, extra: JSONObject = [:]) -> Data {
        var data = extra
        data["name"] = .string(name)
        let err = RPCError(code: code, message: message, data: .object(data))
        return Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .failure(err)).encoded).encoded
    }

    private func dispatch(id: RequestID, method: String, params: JSONValue) -> [Data] {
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
            return [rpcOK(id, (try? JSONValue(encoding: initRes)) ?? .object([:]))]

        case CoveOps.hello.name:
            let hello = HelloResult(
                api: CoveAPI.version,
                hub: HelloResult.Hub(id: "hub-1", name: "Workshop", version: "0.1.0"),
                client: HelloResult.ClientResult(id: "cli-1", device: "dev-phone"),
                modules: [],
                serverTime: Timestamp(rawValue: "2026-12-07T01:00:00.000Z"),
                constants: .defaults
            )
            return [rpcOK(id, (try? JSONValue(encoding: hello)) ?? .object([:]))]

        case CoveOps.watch.name:
            let res = WatchResult(subscriptions: [])
            return [rpcOK(id, (try? JSONValue(encoding: res)) ?? .object([:]))]

        case "input/cancel" where queueTaken, "input/send_now" where queueTaken:
            return [rpcErr(id, code: -32004, name: "input_not_editable", message: "input is sending")]

        case CoveOps.unwatch.name, CoveOps.sessionMarkSeen.name, "session/unsubscribe", "terminal/resize",
            "terminal/detach", "session/interrupt", "input/cancel", "input/send_now", "session/set_meta",
            "session/close":
            return [rpcOK(id, .object([:]))]

        case "interaction/respond":
            if let answer = try? params.decode(as: RespondParams.self) { answers.append(answer) }
            if failAnswer {
                failAnswer = false
                return [rpcErr(id, code: -32009, name: "timed_out", message: "no reply")]
            }
            return [rpcOK(id, .object([:]))]

        case "input/resume":
            if let request = try? params.decode(as: InputResumeParams.self) {
                retries.append(request)
                if let retry = request.retry, retry.expectedRev != pausedInput?.rev {
                    return [rpcErr(id, code: -32010, name: "stale_request", message: "changed")]
                }
            }
            return [rpcOK(id, .object([:]))]

        case CoveOps.sessionSwitchHistory.name:
            historyRequests.append(params)
            let page = switchPages.isEmpty ? SessionSwitchHistoryResult(items: []) : switchPages.removeFirst()
            return [rpcOK(id, (try? JSONValue(encoding: page)) ?? .object([:]))]

        case "session/subscribe":
            receivedTerminalSubscription = params["terminal"] != nil
            var snapshot = conversation ?? makeSampleSnapshot()
            if let request = try? params.decode(as: SubscribeParams.self) {
                subscriptions.append(request)
                if let arrival = withheldSubscription {
                    withheldSubscription = nil
                    arrival.yield(id)
                    arrival.finish()
                    return []
                }
                if !subscriptionErrors.isEmpty {
                    return [
                        rpcErr(
                            id, code: -32004, name: subscriptionErrors.removeFirst(), message: "Subscription rejected")
                    ]
                }
                if request.after == snapshot.cursor {
                    let result = SubscribeResult.replay(.init(cursor: snapshot.cursor))
                    let synced = SessionSynced(session: sessionID, cursor: snapshot.cursor)
                    let reply = rpcOK(id, (try? JSONValue(encoding: result)) ?? .null)
                    return [
                        reply
                            + WireFrameCodec.notification(
                                method: "session/synced", params: try? JSONValue(encoding: synced))
                    ]
                }
            }
            if conversation != nil {
                snapshot.session.id = params["session"]?.stringValue ?? sessionID
                let count = params["tail_turns"]?.intValue ?? 20
                let offset = max(0, snapshot.turns.count - count)
                snapshot.turns = Array(snapshot.turns.suffix(count))
                let ids = Set(snapshot.turns.map(\.id))
                snapshot.items.removeAll { !ids.contains($0.turn) }
                snapshot.interactions.removeAll { !ids.contains($0.turn) }
                snapshot.folds?.removeAll { !ids.contains($0.turn) }
                snapshot.hasMoreBefore = offset > 0
                snapshot.before = offset > 0 ? String(offset) : nil
            } else {
                snapshot.items[0].ext = messageStamp
            }
            if let input = pausedInput {
                snapshot.session.queuePaused = .init(
                    inputID: input.id, reason: input.state == .unknown ? .deliveryUnknown : .sendFailed)
                snapshot.inputs = [input]
            }
            let sub = SubscribeResult.snapshot(SubscribeResult.Snapshot(snapshot: snapshot))
            return [rpcOK(id, (try? JSONValue(encoding: sub)) ?? .object([:]))]

        case "session/history":
            if let conversation, let before = Int(params["before"]?.stringValue ?? "") {
                let start = max(0, before - (params["turns"]?.intValue ?? 20))
                let page = HistoryResult(
                    turns: Array(conversation.turns[start..<before]), items: Array(conversation.items[start..<before]),
                    interactions: [], hasMoreBefore: start > 0, before: start > 0 ? String(start) : nil)
                return [rpcOK(id, (try? JSONValue(encoding: page)) ?? .null)]
            }
            guard params["before"]?.stringValue == "page-1" else {
                return [rpcErr(id, code: -32602, name: "invalid_params", message: "cursor")]
            }
            let ts = Timestamp(rawValue: "2026-12-06T00:00:00.000Z")
            let turn = Turn(
                id: "t-0", pos: 1, initiator: Actor(kind: .user), status: .completed, startedAt: ts, endedAt: ts)
            let page = HistoryResult(turns: [turn], items: [], interactions: [], hasMoreBefore: false)
            return [rpcOK(id, (try? JSONValue(encoding: page)) ?? .object([:]))]

        case "item/content":
            let offset = params["offset"]?.intValue ?? 0
            guard offset == 0 else {
                let second = ItemContentResult(text: "line-2\n", offset: 7, totalBytes: 14, eof: true)
                return [rpcOK(id, (try? JSONValue(encoding: second)) ?? .object([:]))]
            }
            let first = ItemContentResult(text: "line-1\n", offset: 0, totalBytes: 14, eof: false)
            return [rpcOK(id, (try? JSONValue(encoding: first)) ?? .object([:]))]

        case "session/prompt" where !refusals.isEmpty:
            let refusal = refusals.removeFirst()
            return [
                rpcErr(
                    id, code: -32009, name: refusal.name, message: "refused",
                    extra: ["retryable": .bool(refusal.retryable)])
            ]

        case "session/prompt" where rejectPrompts:
            return [
                rpcErr(
                    id, code: -32009, name: CoveErrorName.hostUnreachable.rawValue, message: "node offline",
                    extra: ["retryable": .bool(CoveErrorName.hostUnreachable.retryable)])
            ]

        case "session/prompt", "session/command":
            if method == "session/prompt", let input = params["input_id"]?.stringValue {
                deliveredPrompts.append(input)
            }
            let receipt = InputReceipt(
                inputID: params["input_id"]?.stringValue ?? "in-1",
                state: .delivered,
                replayed: false
            )
            return [rpcOK(id, (try? JSONValue(encoding: receipt)) ?? .object([:]))]

        case "session/rewind" where rejectConfirmation && params["token"] != nil,
            "session/fork" where rejectConfirmation && params["token"] != nil:
            return [rpcErr(id, code: -32009, name: "unexpected", message: "confirm failed")]

        case "session/rewind":
            if params["preview"]?.boolValue == true {
                let target = params["to"]?.stringValue ?? ""
                rewindTargets.append(target)
                let affected = conversation?.turns.drop(while: { $0.id != target }).map(\.id)
                let preview = RewindPreview(
                    token: "rw-tok",
                    turns: affected ?? ["t-1"],
                    files: [.restore, .keep],
                    returnsText: conversation == nil ? "fix tests" : "prompt \(target)"
                )
                return [rpcOK(id, (try? JSONValue(encoding: preview)) ?? .object([:]))]
            }
            return [rpcOK(id, .object([:]))]

        case "session/fork":
            if params["preview"]?.boolValue == true {
                let preview = ForkPreview(token: "fk-tok", turns: conversation?.turns.count ?? 1, files: .shared)
                return [rpcOK(id, (try? JSONValue(encoding: preview)) ?? .object([:]))]
            }
            return [rpcOK(id, .object(["session": .object(["id": .string("sess-forked")])]))]

        default:
            return [rpcOK(id, .object([:]))]
        }
    }

    func makeSampleSnapshot() -> SessionSnapshot {
        let ts = Timestamp(rawValue: "2026-12-07T01:55:00.000Z")
        let source = ItemSource(decoder: "mock", decoderVersion: "1", channel: "transcript")
        let session = Session(
            id: sessionID,
            host: Host(id: "dev-1", name: "Mac mini"),
            agent: AgentInfo(id: "agent-a", name: "Agent A", support: .supported),
            source: .terminal,
            workspace: Workspace(id: "ws-1", name: "cove", branch: "feat/ios"),
            title: "Build iOS Session",
            state: SessionState(
                presence: .live,
                activity: .waiting,
                waitingOn: .permission,
                since: ts,
                fresh: true
            ),
            commands: [
                SlashCommand(name: "compact", description: "Compact context", source: .builtin),
                SlashCommand(name: "model", description: "Change model", source: .builtin, interactive: true),
            ],
            capabilities: Capabilities([
                "session.prompt@1": [:],
                "session.steering@1": [:],
                "session.interrupt@1": [:],
                "session.queue_edit@1": [:],
                "session.rewind@1": [:],
                "session.fork@1": [:],
                "session.commands@1": [:],
                "terminal.view@1": [:],
                "terminal.input@1": [:],
                "input.attachments@1": [
                    "images": .bool(true),
                    "files": .bool(true),
                    "max_count": .number(10),
                ],
            ]),
            createdAt: ts,
            updatedAt: ts,
            lastActivityAt: ts
        )
        let turn = Turn(id: "t-1", pos: 2, initiator: Actor(kind: .user), status: .running, startedAt: ts)
        let userItem = Item(
            id: "u-1",
            turn: "t-1",
            pos: 1,
            rev: 1,
            actor: Actor(kind: .user),
            createdAt: ts,
            final: true,
            fallback: "fix tests",
            body: .userMessage(ItemBody.UserMessage(text: "fix tests", inputID: "accepted", origin: .client)),
            source: source
        )
        let toolItem = Item(
            id: "tool-1",
            turn: "t-1",
            pos: 2,
            rev: 1,
            actor: Actor(kind: .tool),
            createdAt: ts,
            final: true,
            fallback: "Run test",
            body: .toolCall(
                ItemBody.ToolCall(
                    callID: "c-1",
                    name: "run",
                    kind: .execute,
                    title: "Run tests",
                    status: .completed,
                    content: [
                        .command(
                            ToolContent.CommandContent(
                                command: "swift test",
                                exitCode: 0,
                                output: Bounded(text: "line-1", bytes: 14, truncated: .bridge)
                            )
                        )
                    ],
                    durationMs: 420
                )
            ),
            source: source
        )
        let interaction = Interaction(
            id: "int-1",
            occurrence: "occ-1",
            rev: 1,
            turn: "t-1",
            kind: .permission,
            title: "Run git push",
            prompt: "Allow git push?",
            subject: InteractionSubject(summary: "git push", input: .object(["command": .string("git push")])),
            options: [
                InteractionOption(id: "allow", label: "Allow once", kind: .allowOnce),
                InteractionOption(id: "always", label: "Always allow", kind: .allowAlways, persists: true),
                InteractionOption(id: "deny", label: "Deny", kind: .deny),
            ],
            state: .pending,
            answerable: [.client, .terminal],
            createdAt: ts,
            source: source
        )
        return SessionSnapshot(
            session: session,
            cursor: Cursor(epoch: 1, seq: sequence),
            turns: [turn],
            items: [userItem, toolItem],
            interactions: [interaction],
            inputs: [],
            hasMoreBefore: true, before: "page-1"
        )
    }
}

private struct SessionMockTransport: WebSocketTransport {
    let server: SessionMockServer
    func connect(url: URL, bearerToken: String, pinnedFingerprint: Fingerprint) async throws -> any WebSocketConnection
    {
        SessionMockConnection(responder: server)
    }
}

@MainActor
struct DetailHarness {
    let server: SessionMockServer
    let domainModel: DomainModel
    let client: DomainClient
    let detail: SessionDetailModel

    static func connected(
        paused: PendingInput? = nil, now: @escaping @Sendable () -> Date = { .distantPast },
        fileTransfer: FileTransferClient? = nil, switchPages: [SessionSwitchHistoryResult] = [], stamp: Ext? = nil,
        recorder: RuntimeEventRecorder? = nil, subscribe: Bool = true
    ) async -> DetailHarness {
        let server = SessionMockServer()
        await server.pause(paused)
        await server.setHistory(switchPages, stamp: stamp)
        let fingerprint = Fingerprint(strictBase64: Data(repeating: 0x33, count: 32).base64EncodedString())!
        let record = DomainRecord(
            id: "hub-1", name: "Workshop", addresses: ["https://hub.example.test"], fingerprint: fingerprint)
        let domainModel = DomainModel(record: record, now: now)
        let eventCollector = EventBridge()
        let sleeper = ControllableDelayGate()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "tok-1"),
            clientVersion: "0.1.0",
            transport: SessionMockTransport(server: server),
            sleepMs: { ms in try await sleeper.wait(ms: ms) },
            onEvent: { event in
                await eventCollector.forward(event)
                await recorder?.record(event)
            }
        )
        let detail = SessionDetailModel(
            scopedID: ScopedSessionID(domainID: "hub-1", sessionID: "sess-1"), client: client, domainModel: domainModel,
            fileTransfer: fileTransfer)
        // Existing manual resend tests start at the end of the automatic retry window.
        var instant = ContinuousClock.now
        detail.inputTime = InputRetryClock(now: { instant }, sleep: { _ in instant += .seconds(301) })
        await eventCollector.attach(domainModel: domainModel, detailModel: detail)
        await client.connectOnce()
        await eventCollector.waitUntilConnected()
        if subscribe { await detail.subscribe() }
        return DetailHarness(server: server, domainModel: domainModel, client: client, detail: detail)
    }
}

private actor EventBridge {
    private var domainModel: DomainModel?
    private var detailModel: SessionDetailModel?
    private var connected = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func attach(domainModel: DomainModel, detailModel: SessionDetailModel) {
        self.domainModel = domainModel
        self.detailModel = detailModel
    }

    func forward(_ event: DomainClientEvent) async {
        if case .connected = event {
            connected = true
            let pending = waiters
            waiters.removeAll()
            for w in pending { w.resume() }
        }
        if let dm = domainModel {
            await MainActor.run { dm.apply(event) }
        }
        if let detail = detailModel {
            if case .connected = event {
                // As in AppCoordinator, let the read loop deliver replies to the reconnect refresh.
                Task { await detail.handleEvent(event) }
            } else {
                await detail.handleEvent(event)
            }
        }
    }

    func waitUntilConnected() async {
        if connected { return }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }
}

extension SessionMockServer {
    /// One prompt per finished turn, with real tail and history boundaries.
    func showConversation(turns count: Int, epoch: Int = 1, atTurn: Bool? = nil, archived: Bool = false) {
        var snapshot = makeSampleSnapshot()
        if let atTurn { snapshot.session.capabilities["session.fork@1"] = ["at_turn": .bool(atTurn)] }
        if archived { snapshot.session.archivedAt = snapshot.session.createdAt }
        snapshot.session.state.activity = .idle
        snapshot.session.state.waitingOn = nil
        snapshot.cursor = Cursor(epoch: epoch, seq: count * 2)
        snapshot.interactions = []
        let time = snapshot.session.createdAt
        let template = snapshot.items[0]
        snapshot.turns = (1...count).map {
            Turn(
                id: "t-\($0)", pos: $0, initiator: Actor(kind: .user), status: .completed, startedAt: time,
                endedAt: time)
        }
        snapshot.items = snapshot.turns.map { turn in
            var item = template
            item.id = "message-\(turn.id)"
            item.turn = turn.id
            item.pos = turn.pos
            item.body = .userMessage(.init(text: "prompt \(turn.id)", origin: .client))
            return item
        }
        conversation = snapshot
    }
}

extension SessionDetailModel {
    /// The file a reply's link names; nil for a folder.
    func replyFile(_ link: String, base: String? = nil) async -> SessionFileLink? {
        guard case .file(let file) = await linkTarget(link, base: base) else { return nil }
        return file
    }
}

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

    var receivedMethods: [String] = []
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
    private var rejectPrompts = false
    private var failAnswer = false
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
            var snapshot = makeSampleSnapshot()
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
            snapshot.items[0].ext = messageStamp
            if let input = pausedInput {
                snapshot.session.queuePaused = .init(
                    inputID: input.id, reason: input.state == .unknown ? .deliveryUnknown : .sendFailed)
                snapshot.inputs = [input]
            }
            let sub = SubscribeResult.snapshot(SubscribeResult.Snapshot(snapshot: snapshot))
            return [rpcOK(id, (try? JSONValue(encoding: sub)) ?? .object([:]))]

        case "session/history":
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

        case "session/prompt" where rejectPrompts:
            return [
                rpcErr(
                    id, code: -32009, name: CoveErrorName.hostUnreachable.rawValue, message: "node offline",
                    extra: ["retryable": .bool(CoveErrorName.hostUnreachable.retryable)])
            ]

        case "session/prompt", "session/command":
            let receipt = InputReceipt(
                inputID: params["input_id"]?.stringValue ?? "in-1",
                state: .delivered,
                replayed: false
            )
            return [rpcOK(id, (try? JSONValue(encoding: receipt)) ?? .object([:]))]

        case "session/rewind":
            if params["preview"]?.boolValue == true {
                let preview = RewindPreview(
                    token: "rw-tok",
                    turns: ["t-1"],
                    files: [.restore, .keep],
                    returnsText: "fix tests"
                )
                return [rpcOK(id, (try? JSONValue(encoding: preview)) ?? .object([:]))]
            }
            return [rpcOK(id, .object([:]))]

        case "session/fork":
            if params["preview"]?.boolValue == true {
                let preview = ForkPreview(token: "fk-tok", turns: 1, files: .shared)
                return [rpcOK(id, (try? JSONValue(encoding: preview)) ?? .object([:]))]
            }
            return [rpcOK(id, .object(["session": .object(["id": .string("sess-forked")])]))]

        default:
            return [rpcOK(id, .object([:]))]
        }
    }

    private func makeSampleSnapshot() -> SessionSnapshot {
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

@Suite("Session Detail Model & Workspace Actions")
struct SessionDetailModelTests {
    @Test @MainActor func historyPrependsOnceAndKeepsTheVisibleRow() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        let row = try #require(detail.turns.last?.scrollID)
        let position = SessionReadingPosition(rowID: row, offset: -42, followsBottom: false)
        detail.readingPosition = position
        detail.beforeCursor = "bad"
        await detail.loadOlderHistory()
        #expect(detail.historyFailed && detail.failure == nil)
        await detail.refreshFromClient()
        await detail.loadOlderHistory()
        await detail.loadOlderHistory()
        #expect(!detail.hasMoreBefore && !detail.historyFailed)
        #expect(detail.turns.map(\.id) == ["t-0", "t-1"])
        #expect(detail.readingPosition == position)
        #expect(await harness.server.receivedMethods.filter { $0 == "session/history" }.count == 2)
        await harness.client.disconnect()
    }

    @Test @MainActor func restoreOnlyLoadsMissingHistoryForAReaderAwayFromBottom() async {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        detail.readingPosition = SessionReadingPosition(
            rowID: "turn-t-0", offset: -15, followsBottom: true, turnPosition: 1)
        await detail.restoreReadingHistory()
        #expect(detail.turns.map(\.id) == ["t-1"])
        detail.readingPosition = SessionReadingPosition(
            rowID: "turn-t-0", offset: -15, followsBottom: false, turnPosition: 1)
        await detail.restoreReadingHistory()
        #expect(detail.turns.map(\.id) == ["t-0", "t-1"])
        #expect(detail.readingPosition?.offset == -15)
        #expect(await harness.server.receivedMethods.filter { $0 == "session/history" }.count == 1)
        await harness.client.disconnect()
    }

    @Test @MainActor func subscribeProjectsTimelineCardsAndPaginationWithoutTerminal() async throws {
        let harness = await DetailHarness.connected()
        let client = harness.client
        let detail = harness.detail
        let domainModel = harness.domainModel
        let server = harness.server
        #expect(await server.receivedTerminalSubscription == false)

        #expect(detail.header.title == "Build iOS Session")
        #expect(detail.header.capabilities.hasChat)
        #expect(detail.header.capabilities.canRewind)
        #expect(detail.turns.count == 1)
        #expect(detail.pendingCard?.kind == .permission)
        #expect(detail.pendingCard?.command == "git push")
        #expect(detail.pendingCard?.options.count == 3)

        // Paginated item/content fetches full text across chunks.
        let full = try await detail.fetchFullContent(itemID: "tool-1", field: "content.0")
        #expect(full.text == "line-1\nline-2\n" && !full.isTruncated)

        #expect(detail.header.slashCommands.first { $0.name == "model" }?.interactive == true)
        // Slash command routes to session/command.
        detail.draftText = "/compact"
        await detail.sendCurrentDraft()
        let methods = await server.receivedMethods
        #expect(methods.contains("session/command"))

        // Rewind preview -> confirm restores returned text.
        await detail.previewRewind(to: "t-1")
        if case .rewind(_, _, let affected, let canRestore, _) = detail.activePreview {
            #expect(affected == ["t-1"])
            #expect(canRestore)
        } else {
            Issue.record("Expected rewind preview")
        }
        // components §6: the “Undo file changes too” switch starts on when the agent can put files back.
        #expect(detail.rewindRestoresFiles)
        detail.rewindRestoresFiles = false
        await detail.confirmRewind()
        #expect(detail.draftText == "fix tests")

        // Fork preview -> confirm returns new session ID.
        await detail.previewFork(at: "t-1")
        let forkedID = await detail.confirmFork()
        #expect(forkedID == "sess-forked")

        await detail.unsubscribe()
        #expect(await client.sessionSnapshot(for: "sess-1") == nil)
        let reopened = SessionDetailModel(scopedID: detail.scopedID, client: client, domainModel: domainModel)
        let methodsBeforeReopen = await server.receivedMethods
        await reopened.refreshFromClient()
        #expect(reopened.turns.count == 1)
        #expect(reopened.header.title == "Build iOS Session")
        #expect(await server.receivedMethods == methodsBeforeReopen)
        await client.resetSessionAndWatchState()
        await reopened.refreshFromClient()
        #expect(reopened.turns.isEmpty)
        await client.disconnect()
    }

    @Test @MainActor func failedSendStaysAsUnsentBubbleThatResendsUnderTheSameID() async throws {
        let harness = await DetailHarness.connected()
        let server = harness.server
        let detail = harness.detail
        let client = harness.client
        await server.setRejectPrompts(true)
        detail.draftText = "ship it"
        await detail.sendCurrentDraft()

        // The message stays in the conversation, unsent, with the reason; the draft does not come back.
        #expect(detail.draftText.isEmpty)
        #expect(detail.sendFailures == 1)
        #expect(detail.failure == nil)
        let unsent = try #require(detail.sendingMessages.first { $0.text == "ship it" })
        #expect(unsent.failure?.action == .send)
        #expect(unsent.failure?.reason == .deviceOffline(machine: detail.header.deviceName))
        #expect(unsent.failure?.details.hasPrefix("host_unreachable") == true)

        detail.draftText = "behind the first"
        await detail.sendCurrentDraft()
        let deferred = try #require(detail.queuedInputs.last)
        #expect(deferred.text == "behind the first")
        #expect(await server.promptInputIDs == [unsent.id])
        #expect(detail.latestSentInputID == unsent.id)

        // Resend goes out under the same input id and the failure clears.
        await server.setRejectPrompts(false)
        await detail.resendUnsent(id: unsent.id)
        #expect(detail.sendingMessages.allSatisfy { $0.failure == nil })
        #expect(detail.sendFailures == 1)
        #expect(await server.promptInputIDs == [unsent.id, unsent.id, deferred.id])
        #expect(detail.queuedInputs.isEmpty)
        await detail.resendUnsent(id: unsent.id)
        #expect(await server.promptInputIDs.count == 3)

        // Delete drops an unsent message without asking the hub.
        await server.setRejectPrompts(true)
        detail.draftText = "again"
        await detail.sendCurrentDraft()
        let second = try #require(detail.sendingMessages.first { $0.text == "again" })
        let methodsBefore = await server.receivedMethods
        detail.deleteUnsent(id: second.id)
        #expect(!detail.sendingMessages.contains { $0.id == second.id })
        #expect(await server.receivedMethods == methodsBefore)
        await client.disconnect()
    }

    /// states.md §2: inside the hub's silent period the composer still takes a message, which shows as usual and
    /// goes once the hub is back; when the period runs out first, it did not go.
    @Test @MainActor func aMessageWrittenWhileTheHubIsAwayWaitsForItThenGivesUp() async throws {
        let harness = await DetailHarness.connected()
        let server = harness.server
        let detail = harness.detail
        let client = harness.client
        let domainModel = harness.domainModel
        let prompts = { await server.receivedMethods.filter { $0 == "session/prompt" }.count }

        // The hub drops: the message is written, shown, and kept, not sent and not failed.
        domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        detail.draftText = "held"
        await detail.sendCurrentDraft()
        #expect(detail.draftText.isEmpty)
        let held = try #require(detail.sendingMessages.first { $0.text == "held" })
        #expect(held.failure == nil)
        #expect(await prompts() == 0)

        // Back in time: it goes out once, under the id it was written with.
        domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        await detail.deliverHeldMessages()
        #expect(await prompts() == 1)
        #expect(await server.promptInputIDs == [held.id])
        #expect(detail.sendFailures == 0)

        // The silent period ends while an attempt is under way: nothing fails until that attempt has its answer.
        domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        detail.draftText = "just in time"
        await detail.sendCurrentDraft()
        domainModel.apply(.stateChanged(.handshaking))
        await detail.silentPeriodEnded()
        await detail.handleEvent(.stateChanged(.handshaking))
        #expect(detail.sendingMessages.first { $0.text == "just in time" }?.failure == nil)
        domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        await detail.deliverHeldMessages()
        #expect(await prompts() == 2)
        #expect(detail.sendFailures == 0)

        // Away past the silent period and the last try fails: it becomes unsent, and a later reconnect does not send it.
        domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        detail.draftText = "late"
        await detail.sendCurrentDraft()
        domainModel.apply(.stateChanged(.connecting(address: "hub.example.test", attempt: 1)))
        await detail.silentPeriodEnded()
        #expect(detail.sendingMessages.first { $0.text == "late" }?.failure == nil)
        await detail.handleEvent(
            .stateChanged(.reconnecting(attempt: 1, delayMs: 500, lastFailure: .network("refused"))))
        let late = try #require(detail.sendingMessages.first { $0.text == "late" })
        #expect(late.failure?.reason == .hubNoReply)
        #expect(detail.sendFailures == 1)
        domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        await detail.deliverHeldMessages()
        #expect(await prompts() == 2)
        await client.disconnect()
    }

    /// states.md §2: what was held goes out in the order it was written, each under the id it was given.
    @Test @MainActor func heldMessagesGoInOrderUnderTheirOwnIDs() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        harness.domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        for text in ["first", "second"] {
            detail.draftText = text
            await detail.sendCurrentDraft()
        }
        #expect(detail.sendingMessages.map(\.text) == ["first", "second"])
        let ids = detail.sendingMessages.map(\.id)

        harness.domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        await detail.deliverHeldMessages()
        #expect(await harness.server.promptInputIDs == ids)
        await harness.client.disconnect()
    }

    /// states.md §2: an outdated app or hub, or a revoked pairing, is not a blip the silent period waits out; what
    /// was held did not go out, at once, and a later reconnect does not send it.
    @Test(arguments: [
        DomainConnectionState.clientOutdated(minVersion: "9"), .hubOutdated(supportedAPI: [9]), .credentialRevoked,
    ])
    @MainActor func heldMessagesDoNotWaitOnAConnectionThatWillNotComeBack(_ state: DomainConnectionState) async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        harness.domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        detail.draftText = "held"
        await detail.sendCurrentDraft()

        harness.domainModel.apply(.stateChanged(state))
        await detail.handleEvent(.stateChanged(state))
        let held = try #require(detail.sendingMessages.first { $0.text == "held" })
        #expect(held.failure?.action == .send)
        #expect(detail.sendFailures == 1)

        harness.domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        await detail.deliverHeldMessages()
        #expect(await harness.server.promptInputIDs.isEmpty)
        await harness.client.disconnect()
    }

    @Test @MainActor func aSilentOutageTriggersAnImmediateConnectionEvenWithNoHeldMessages() async {
        let clock = DetailTestClock(Date(timeIntervalSince1970: 1_000))
        let harness = await DetailHarness.connected(now: { clock.now })
        let client = harness.client
        let generation = await client.activeConnectionGeneration
        harness.domainModel.apply(
            .stateChanged(.reconnecting(attempt: 2, delayMs: 30_000, lastFailure: .network("test"))))
        await harness.detail.refreshFromClient()
        #expect(harness.detail.visibleComposerBlock == nil)
        #expect(harness.detail.displayDotState == .waiting)
        clock.now = clock.now.addingTimeInterval(ConnectionNoticeRules.grace)
        await harness.detail.waitOutComposerNotice()
        #expect(await client.activeConnectionGeneration > generation)
        #expect(await harness.server.promptInputIDs.isEmpty)
        await client.disconnect()
    }

    @Test @MainActor func theNoticeShowsForTheWholePageOnceItsDelayIsOver() async throws {
        let clock = DetailTestClock(Date(timeIntervalSince1970: 1_000))
        let harness = await DetailHarness.connected(now: { clock.now })
        let detail = harness.detail
        harness.domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        #expect(detail.composerNotice?.block == .hubUnreachable)
        #expect(detail.visibleComposerBlock == nil)

        clock.now = Date(timeIntervalSince1970: 1_000 + ConnectionNoticeRules.grace)
        await detail.waitOutComposerNotice()
        #expect(detail.visibleComposerBlock == .hubUnreachable)

        harness.domainModel.apply(.stateChanged(.connected))
        #expect(detail.visibleComposerBlock == nil)
        await harness.client.disconnect()
    }
}

/// A session page on a connected mock hub.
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
        await eventCollector.attach(domainModel: domainModel, detailModel: detail)
        await client.connectOnce()
        await eventCollector.waitUntilConnected()
        if subscribe { await detail.subscribe() }
        return DetailHarness(server: server, domainModel: domainModel, client: client, detail: detail)
    }
}

// Tests move it on one thread between steps only.
private final class DetailTestClock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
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

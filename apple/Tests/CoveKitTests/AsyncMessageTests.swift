import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Async messages and questions", .timeLimit(.minutes(1)))
struct AsyncMessageTests {
    private static let ts = Timestamp(rawValue: "2026-12-17T09:00:00.000Z")
    private static let source = ItemSource(decoder: "codex", decoderVersion: "1.1.9", channel: "transcript")

    private func baseSnapshot() -> SessionSnapshot {
        let session = Session(
            id: "s-1",
            host: Host(id: "dev-1", name: "Mac mini"),
            agent: AgentInfo(id: "codex", name: "Codex", support: .supported),
            source: .terminal,
            workspace: Workspace(id: "ws-1", name: "cove", branch: "main"),
            title: "Fix reconnect",
            state: SessionState(presence: .live, activity: .working, turn: "t-1", since: Self.ts, fresh: true),
            capabilities: Capabilities(["session.prompt@1": [:], "session.steering@1": [:], "session.queue@1": [:]]),
            createdAt: Self.ts,
            updatedAt: Self.ts,
            lastActivityAt: Self.ts
        )
        return SessionSnapshot(
            session: session,
            cursor: Cursor(epoch: 1, seq: 1),
            turns: [Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: Self.ts)],
            items: [
                Item(
                    id: "u-1", turn: "t-1", pos: 1, rev: 1, actor: Actor(kind: .user), createdAt: Self.ts,
                    final: true, fallback: "run checks",
                    body: .userMessage(.init(text: "run checks", origin: .client)), source: Self.source)
            ],
            interactions: [],
            inputs: [],
            hasMoreBefore: false
        )
    }

    private func project(_ snapshot: SessionSnapshot) -> ProjectedSessionDetail {
        SessionProjector.project(
            domainID: "d-1", sessionID: snapshot.session.id, snapshot: snapshot, coveSession: nil, status: nil,
            streamedTexts: [:], deviceName: "Mac mini", deviceOnline: true, domainReachable: true)
    }

    @Test func asyncDeliveryOverridesPhaseStaysOutsideFoldAndNeverBlocks() {
        var snapshot = baseSnapshot()
        snapshot.items.append(contentsOf: [
            Item(
                id: "tool-1", turn: "t-1", pos: 2, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
                final: true, fallback: "Run",
                body: .toolCall(
                    .init(callID: "c1", name: "Bash", kind: .execute, title: "Run tests", status: .completed)),
                source: Self.source),
            Item(
                id: "async-plain", turn: "t-1", pos: 3, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
                final: true, fallback: "Passed on simulator.",
                body: .agentMessage(.init(text: "Passed on simulator.", delivery: .async, phase: .final)),
                source: Self.source),
            Item(
                id: "async-q", turn: "t-1", pos: 4, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
                final: true, fallback: "Which scenarios?",
                body: .agentMessage(
                    .init(
                        text: "Which scenarios?",
                        delivery: .async,
                        questions: [
                            .init(title: "Which scenarios?", options: ["Reconnect and resume", "Reconnect only"])
                        ],
                        phase: .final
                    )),
                source: Self.source),
            Item(
                id: "tool-2", turn: "t-1", pos: 5, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
                final: false, fallback: "Editing",
                body: .toolCall(
                    .init(callID: "c2", name: "Edit", kind: .edit, title: "Edit reconnect.ts", status: .running)),
                source: Self.source),
        ])

        let projected = project(snapshot)
        #expect(projected.pendingCard == nil)
        #expect(projected.turns.first?.isTerminal == false)
        #expect(projected.asyncQuestions.map(\.itemID) == ["async-q"])
        #expect(projected.asyncQuestions.first?.questions.first?.options == ["Reconnect and resume", "Reconnect only"])

        // Both async messages sit outside stepGroups (never folded into Worked for).
        let groups = projected.turns.first?.stepGroups()
        #expect(groups?.groups["tool-1"]?.map(\.id) == ["tool-1"])
        #expect(groups?.groups["tool-2"]?.map(\.id) == ["tool-2"])
    }

    @Test func crossClientReceiptsDeduplicateQueuedAndAnsweredQuestions() {
        var snapshot = baseSnapshot()
        let qItem = Item(
            id: "async-q", turn: "t-1", pos: 2, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
            final: true, fallback: "Cover both?",
            body: .agentMessage(
                .init(
                    text: "Cover both?",
                    delivery: .async,
                    questions: [.init(title: "Cover both?", options: ["Yes", "No"])]
                )),
            source: Self.source)
        snapshot.items.append(qItem)

        // Queued PendingInput settles the question across clients as `.queued`.
        snapshot.inputs = [
            PendingInput(
                id: "inp-1", rev: 1, kind: .prompt, parts: [.text("Yes")], state: .queued, position: 1,
                createdAt: Self.ts, updatedAt: Self.ts, ext: SessionProjector.asyncReplyExt(itemID: "async-q"))
        ]
        let queued = project(snapshot)
        #expect(queued.asyncQuestions.isEmpty)
        if case .asyncMessage(let msg, _) = queued.turns.first?.items.last {
            #expect(msg.replyState == .queued)
        } else {
            Issue.record("Expected asyncMessage item")
        }

        // Failed PendingInput keeps question unsettled so user can retry.
        snapshot.inputs[0].state = .failed
        #expect(project(snapshot).asyncQuestions.map(\.itemID) == ["async-q"])

        // Delivered user_message settles as `.answered` across reopen.
        snapshot.inputs = []
        snapshot.items.append(
            Item(
                id: "u-ans", turn: "t-1", pos: 3, rev: 1, actor: Actor(kind: .user), createdAt: Self.ts,
                final: true, fallback: "Yes",
                body: .userMessage(.init(text: "Yes", delivery: .steer, origin: .client)),
                source: Self.source,
                ext: SessionProjector.asyncReplyExt(itemID: "async-q")))
        let answered = project(snapshot)
        #expect(answered.asyncQuestions.isEmpty)
        if case .asyncMessage(let msg, _) = answered.turns.first?.items[1] {
            #expect(msg.replyState == .answered)
        } else {
            Issue.record("Expected asyncMessage item at index 1")
        }
    }

    @Test @MainActor func dismissReopenAndEditKeepOtherDraftsAndReceiptsIndependent() async {
        let detail = await DetailHarness.connected(subscribe: false).detail
        let item = TimelineAsyncMessage(
            itemID: "async-42", text: "Where?", questions: [.init(title: "Where?", options: ["Here", "There"])])
        let id = item.itemID
        detail.asyncQuestions = [item]
        detail.draftText = "composer draft"
        detail.asyncErrors = [id: "failed", "other": "failed"]
        detail.asyncQuestionDrafts[id] = .init(folded: true, answers: [.init(selected: 1, text: "note")])
        detail.clearAsyncError(for: id)
        #expect(detail.asyncErrors == ["other": "failed"])
        detail.dismissAsyncQuestion(id)
        #expect(detail.activeAsyncQuestion == nil)
        #expect(detail.localAsyncReceipts.isEmpty)
        detail.reopenAsyncQuestion(id)
        #expect(detail.activeAsyncQuestion == item)
        #expect(detail.asyncQuestionDrafts[id] == .init(folded: false, answers: [.init(selected: 1, text: "note")]))
        #expect(detail.draftText == "composer draft")
        #expect(SessionDetailModel.asyncInputID(for: id) == "async-reply:async-42")
        detail.localAsyncReceipts[id] = .queued
        #expect(detail.activeAsyncQuestion == nil)
        #expect(detail.asyncReplyState(for: item) == .queued)
    }

    @Test func steerFallsBackOnlyIfTheBridgeDidNotAcceptTheInput() {
        func rejection(_ name: String) -> CoveCallError {
            .rpc(CoveRPCError(code: -32000, message: name, data: .init(name: name, retryable: false)))
        }
        #expect(SessionDetailModel.isSteerFallbackError(rejection("not_working")))
        #expect(SessionDetailModel.isSteerFallbackError(rejection("capability_missing")))
        #expect(!SessionDetailModel.isSteerFallbackError(rejection("result_unknown")))
        #expect(!SessionDetailModel.isSteerFallbackError(rejection("interaction_pending")))
    }

    @Test func formatsSingleAndMultiQuestionAnswersCleanly() {
        let single = SessionProjector.formatAsyncAnswer(
            questions: [.init(title: "Which?", options: ["A", "B"])],
            answers: [.init(selected: 0, text: "")]
        )
        #expect(single == "A")

        let multi = SessionProjector.formatAsyncAnswer(
            questions: [
                .init(title: "First?", options: ["A", "B"]),
                .init(title: "Second?", options: ["X", "Y"]),
            ],
            answers: [
                .init(selected: 1, text: "with note"),
                .init(selected: nil, text: "Custom"),
            ]
        )
        #expect(multi == "First?\nB — with note\n\nSecond?\nCustom")
    }
}

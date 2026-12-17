import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Step checklist", .timeLimit(.minutes(1)))
struct StepChecklistTests {
    private static let ts = Timestamp(rawValue: "2026-12-17T09:00:00.000Z")
    private static let source = ItemSource(decoder: "agy", decoderVersion: "1.1.6", channel: "transcript")

    private func baseSnapshot() -> SessionSnapshot {
        let session = Session(
            id: "s-1",
            host: Host(id: "dev-1", name: "Mac mini"),
            agent: AgentInfo(id: "agy", name: "Antigravity", support: .supported),
            source: .terminal,
            workspace: Workspace(id: "ws-1", name: "cove", branch: "main"),
            title: "Fix reconnect",
            state: SessionState(presence: .live, activity: .working, turn: "t-1", since: Self.ts, fresh: true),
            capabilities: Capabilities([:]),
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
                    final: true, fallback: "fix it",
                    body: .userMessage(.init(text: "fix it", origin: .client)), source: Self.source)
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

    @Test func projectsActiveTodosOutsidePaginationAndKeepsInlineHistory() {
        var snapshot = baseSnapshot()
        let entries: [TodoEntry] = [
            .init(text: "Reproduce", status: .completed),
            .init(text: "Deduplicate", status: .inProgress),
            .init(text: "Verify reconnect", status: .pending),
        ]
        // Item id is paged out, but `todos.turn` links to the active turn.
        snapshot.session.todos = TodoList(entries: entries, item: "paged-out", turn: "t-1", updatedAt: Self.ts)

        let projected = project(snapshot)
        #expect(projected.stepChecklist?.itemID == "paged-out")
        #expect(projected.stepChecklist?.turnID == "t-1")
        #expect(projected.stepChecklist?.completedCount == 1)
        #expect(projected.stepChecklist?.totalCount == 3)
        #expect(projected.stepChecklist?.currentIndex == 1)
        #expect(projected.stepChecklist?.currentTitle == "Deduplicate")
    }

    @Test func clearsOnEmptyListAllTerminalEntriesOrEndedOwningTurn() {
        var snapshot = baseSnapshot()
        snapshot.session.todos = TodoList(entries: [], item: "clear", turn: "t-1", updatedAt: Self.ts)
        #expect(project(snapshot).stepChecklist == nil)

        snapshot.session.todos = TodoList(
            entries: [
                .init(text: "One", status: .completed),
                .init(text: "Two", status: .failed),
                .init(text: "Three", status: .skipped),
                .init(text: "Four", status: .cancelled),
            ],
            item: "all-done", turn: "t-1", updatedAt: Self.ts)
        let allEnded = project(snapshot)
        #expect(allEnded.stepChecklist == nil)
        #expect(allEnded.turns.first?.isTerminal == false)

        snapshot.session.todos = TodoList(
            entries: [.init(text: "Unfinished", status: .inProgress)],
            item: "still-open", turn: "t-1", updatedAt: Self.ts)
        for status: TurnStatus in [.completed, .interrupted, .failed] {
            snapshot.turns = [
                Turn(
                    id: "t-1", pos: 1, initiator: Actor(kind: .user), status: status, startedAt: Self.ts,
                    endedAt: Self.ts)
            ]
            #expect(project(snapshot).stepChecklist == nil)
        }
    }

    @Test func staysVisibleAlongsidePlanApprovalAndIgnoresFailedTodoFallback() {
        var snapshot = baseSnapshot()
        let okCall = Item(
            id: "todo-ok", turn: "t-1", pos: 2, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
            final: true, fallback: "Updated steps",
            body: .toolCall(
                .init(
                    callID: "todo-ok", name: "update_steps", kind: .todo, title: "Updated steps", status: .completed,
                    content: [
                        .todo(
                            entries: [
                                .init(text: "Step 1", status: .completed),
                                .init(text: "Step 2", status: .inProgress),
                            ])
                    ])),
            source: Self.source)
        let failedCall = Item(
            id: "todo-fail", turn: "t-1", pos: 3, rev: 1, actor: Actor(kind: .agent), createdAt: Self.ts,
            final: true, fallback: "Failed update",
            body: .toolCall(
                .init(
                    callID: "todo-fail", name: "update_steps", kind: .todo, title: "Updated steps", status: .failed,
                    content: [.todo(entries: [.init(text: "Should ignore", status: .inProgress)])])),
            source: Self.source)
        snapshot.items.append(contentsOf: [okCall, failedCall])
        snapshot.interactions = [
            Interaction(
                id: "plan-1", occurrence: "1", rev: 1, turn: "t-1", kind: .planApproval, title: "Approve plan",
                prompt: "# Plan", options: [.init(id: "approve", label: "Approve", kind: .allowOnce)],
                state: .pending, answerable: [.client],
                createdAt: Self.ts, source: Self.source)
        ]

        let projected = project(snapshot)
        #expect(projected.pendingCard?.kind == .planApproval)
        #expect(projected.stepChecklist?.itemID == "todo-ok")
        #expect(projected.stepChecklist?.currentTitle == "Step 2")
        // Both inline todo tool calls remain inspectable in the timeline.
        let todoKinds = projected.turns.first?.items.compactMap { item -> TimelineToolCall.Kind? in
            if case .toolCall(let call) = item { return call.kind }
            return nil
        }
        #expect(todoKinds == [.todo, .todo])
    }
}

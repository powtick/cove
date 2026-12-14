import AgentBridgeKit
import CoveKit
import Testing

struct SessionLaunchProgressTests {
    @Test func promptWaitSurvivesUnrelatedStatusUpdatesAndClearsOnNull() throws {
        let raw = JSONValue.object(["session": .string("s"), "awaiting_prompt": .bool(true)])
        let waiting = try raw.decode(as: SessionStatus.self)
        let update = waiting.merging(SessionStatus(session: "s", inputDraft: .value(false)))
        #expect(update.awaitingPrompt == .value(true))
        let clear = JSONValue.object(["session": .string("s"), "awaiting_prompt": .null])
        #expect(try update.merging(clear.decode(as: SessionStatus.self)).awaitingPrompt == .absent)
    }

    @Test func stepsKeepTheOriginalRequestAndTheActualWorktreeName() throws {
        let notice = CoveNotifications.sessionLaunchProgress
        #expect(notice.name == "_cove/session/launch_progress")
        let raw = JSONValue.object([
            "request_id": .string("request"),
            "stage": .string("creating_worktree"),
            "worktree_name": .string("topic"),
        ])
        let step = try notice.decodeParams(raw)
        #expect(step == .creatingWorktree(.init(requestID: "request", worktreeName: "topic")))
        let future = JSONValue.object(["request_id": .string("request"), "stage": .string("future")])
        #expect(try notice.decodeParams(future) == .unknown(future))
    }
}

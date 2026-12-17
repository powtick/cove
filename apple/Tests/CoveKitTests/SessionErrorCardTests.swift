import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Regression checks for iOS session error card placement and deduplication (`design/states.md` §1).
@Suite("Session error cards", .timeLimit(.minutes(1)))
struct SessionErrorCardTests {
    private static let quotaMessage = "You've hit your limit · resets 5pm (UTC)"
    private static let quotaDetails = "usage_limit\n\(quotaMessage)"

    @Test func failedTurnWithSameStateErrorHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
            )
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "check status", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]

        let view = project(snapshot)
        #expect(view.header.dotState == .error)
        #expect(view.header.errorName == "usage_limit")
        #expect(view.header.errorMessage == Self.quotaMessage)
        #expect(inlineErrorDetails(in: view.turns) == [Self.quotaDetails])
        #expect(view.tailErrorDetails == nil)
    }

    @Test func runningTurnWithStateErrorShowsTailCardWhenNoInlineMatch() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .working
        snapshot.session.state.error = SessionState.ErrorInfo(name: "api_error", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: ts)
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "check status", at: ts)
        ]

        let view = project(snapshot)
        #expect(view.header.dotState == .error)
        #expect(inlineErrorDetails(in: view.turns).isEmpty)
        #expect(view.tailErrorDetails == "api_error\n\(Self.quotaMessage)")
    }

    @Test func runningTurnWithSameInlineErrorHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .working
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: ts)
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "check status", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]

        let single = project(snapshot)
        #expect(inlineErrorDetails(in: single.turns) == [Self.quotaDetails])
        #expect(single.tailErrorDetails == nil)

        // Running retry turn that already renders the same error item also hides the tail card.
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "api_error", message: "earlier error")
            ),
            Turn(id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .running, startedAt: ts),
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "earlier error", at: ts),
            userItem(id: "u-2", turn: "t-2", pos: 3, text: "retry", at: ts),
            errorItem(id: "error-t-2", turn: "t-2", pos: 4, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]
        let retry = project(snapshot)
        #expect(inlineErrorDetails(in: [retry.turns[1]]) == [Self.quotaDetails])
        #expect(retry.tailErrorDetails == nil)
    }

    @Test func completedTurnWithSameInlineErrorHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .completed, startedAt: ts, endedAt: ts)
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "check status", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]

        let view = project(snapshot)
        #expect(inlineErrorDetails(in: view.turns) == [Self.quotaDetails])
        #expect(view.tailErrorDetails == nil)
    }

    @Test func failedTurnFollowedByRunningRetryKeepsHistoryCardAndClearsTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .working
        snapshot.session.state.error = nil
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
            ),
            Turn(id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .running, startedAt: ts),
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first try", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
            userItem(id: "u-2", turn: "t-2", pos: 3, text: "retry", at: ts),
        ]

        let view = project(snapshot)
        #expect(view.header.dotState == .running)
        #expect(view.header.errorName == nil)
        #expect(view.header.errorMessage == nil)
        #expect(view.tailErrorDetails == nil)
        #expect(view.turns.count == 2)
        #expect(inlineErrorDetails(in: [view.turns[0]]) == [Self.quotaDetails])
        #expect(inlineErrorDetails(in: [view.turns[1]]).isEmpty)
    }

    @Test func stateErrorWithoutLoadedTurnsShowsTailCard() throws {
        // Pre-subscribe summary (no snapshot yet).
        var row = try #require(MockHubFixture.loadDefault().sessions.first { $0.archivedAt == nil })
        row.summary.state.activity = .idle
        row.summary.state.startupBlocked = nil
        row.summary.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        row.summary.pendingInteractions = 0
        row.background = nil

        let preSubscribe = SessionProjector.project(
            domainID: "fixture-hub",
            sessionID: row.summary.id,
            snapshot: nil,
            coveSession: row,
            status: nil,
            streamedTexts: [:],
            deviceName: "Fixture",
            deviceOnline: true,
            domainReachable: true
        )
        #expect(preSubscribe.turns.isEmpty)
        #expect(preSubscribe.header.dotState == .error)
        #expect(preSubscribe.tailErrorDetails == Self.quotaDetails)

        // Subscribed snapshot with state.error and no loaded turns.
        var snapshot = try baseSnapshot()
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = []
        snapshot.items = []

        let emptySnapshot = project(snapshot)
        #expect(emptySnapshot.turns.isEmpty)
        #expect(emptySnapshot.header.dotState == .error)
        #expect(emptySnapshot.tailErrorDetails == Self.quotaDetails)
    }

    @Test func failedTurnWithoutMatchingInlineErrorKeepsTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        let exitMessage = "the agent exited"
        let exitDetails = "agent_exited\n\(exitMessage)"
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "agent_exited", message: exitMessage)
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "agent_exited", message: exitMessage)
            )
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "run", at: ts)
        ]

        // Failed turn with no inline error item falls back to tail card.
        let noInline = project(snapshot)
        #expect(inlineErrorDetails(in: noInline.turns).isEmpty)
        #expect(noInline.tailErrorDetails == exitDetails)

        // Failed turn with a different inline error still shows the current session error in tail.
        snapshot.items.append(
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "transient 502", at: ts)
        )
        let differentInline = project(snapshot)
        #expect(inlineErrorDetails(in: differentInline.turns) == ["api_error\ntransient 502"])
        #expect(differentInline.tailErrorDetails == exitDetails)
    }

    @Test func failedTurnFollowedByRunningTurnBeforeStateErrorClearsHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
            ),
            Turn(id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .running, startedAt: ts),
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first try", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
            userItem(id: "u-2", turn: "t-2", pos: 3, text: "retry", at: ts),
        ]

        let intermediate = project(snapshot)
        #expect(intermediate.header.dotState == .error)
        #expect(inlineErrorDetails(in: intermediate.turns) == [Self.quotaDetails])
        #expect(intermediate.tailErrorDetails == nil)

        // Even if the running retry turn has a different error item, the earlier loaded turn still shows state.error.
        var withRunningError = snapshot
        withRunningError.items.append(
            errorItem(id: "error-t-2", turn: "t-2", pos: 4, name: "api_error", message: "transient 502", at: ts)
        )
        #expect(project(withRunningError).tailErrorDetails == nil)

        // If no loaded turn shows state.error, keep the tail card.
        var withDifferentPrevious = snapshot
        withDifferentPrevious.items[1] = errorItem(
            id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "earlier error", at: ts
        )
        #expect(project(withDifferentPrevious).tailErrorDetails == Self.quotaDetails)
    }

    @Test func earlierFailedTurnHidesTailCardEvenAfterLaterCompletedTurn() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        let repeatedMessage = "The API request failed."
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "api_error", message: repeatedMessage)
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "api_error", message: repeatedMessage)
            ),
            Turn(id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .completed, startedAt: ts, endedAt: ts),
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: repeatedMessage, at: ts),
            userItem(id: "u-2", turn: "t-2", pos: 3, text: "second", at: ts),
        ]

        let view = project(snapshot)
        #expect(inlineErrorDetails(in: [view.turns[0]]) == ["api_error\n\(repeatedMessage)"])
        #expect(view.tailErrorDetails == nil)
    }

    @Test func pendingLocalPromptWhileLastFailedTurnShowsSameErrorStillHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
            )
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]

        let view = project(
            snapshot,
            localSending: [SendingMessageProjection(id: "inp-retry", text: "try again")]
        )
        #expect(view.sendingMessages.count == 1)
        #expect(view.header.dotState == .error)
        #expect(view.tailErrorDetails == nil)
    }

    @Test func waitingOrArchivedSessionHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .waiting
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = []
        snapshot.items = []
        #expect(project(snapshot).tailErrorDetails == nil)

        snapshot.session.state.activity = .idle
        snapshot.session.archivedAt = ts
        #expect(project(snapshot).tailErrorDetails == nil)
    }

    @Test func hiddenAndSubagentErrorItemsAreDroppedAndDoNotSuppressTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed, startedAt: ts, endedAt: ts)
        ]

        // Hidden error item is neither rendered nor counted toward deduplication.
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            errorItem(
                id: "error-hidden", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts,
                hidden: true),
        ]
        let hiddenView = project(snapshot)
        #expect(inlineErrorDetails(in: hiddenView.turns).isEmpty)
        #expect(hiddenView.tailErrorDetails == Self.quotaDetails)

        // Subagent error item (even with parent == nil) is dropped from the main timeline and does not suppress tail.
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            errorItem(
                id: "error-subagent", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts,
                actor: Actor(kind: .subagent, id: "sub-1")),
        ]
        let subagentView = project(snapshot)
        #expect(inlineErrorDetails(in: subagentView.turns).isEmpty)
        #expect(subagentView.tailErrorDetails == Self.quotaDetails)
    }

    @Test func emptyMessageWithErrorNameShowsTailCardAndMatchesByName() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "launch_failed", message: "")
        snapshot.turns = []
        snapshot.items = []

        // Summary / empty turns with empty message still renders code in tail card Details.
        #expect(project(snapshot).tailErrorDetails == "launch_failed")

        // Inline error item with empty message and matching name carries the code and suppresses the tail card.
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed, startedAt: ts, endedAt: ts)
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "start", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "launch_failed", message: "", at: ts),
        ]
        let matched = project(snapshot)
        #expect(inlineErrorDetails(in: matched.turns) == ["launch_failed"])
        #expect(matched.tailErrorDetails == nil)

        // Different error name with empty message does not suppress the tail card.
        snapshot.items[1] = errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "", at: ts)
        let mismatched = project(snapshot)
        #expect(inlineErrorDetails(in: mismatched.turns) == ["api_error"])
        #expect(mismatched.tailErrorDetails == "launch_failed")
    }

    @Test @MainActor func sessionDetailModelDeduplicatesTailCardAcrossSubscribeAndRetry() async throws {
        let h = try await MenuHarness.connected()
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try #require(fixture.abpSnapshots[h.detail.sessionID])
        let ts = snapshot.session.createdAt
        snapshot.session.archivedAt = nil
        snapshot.session.state.presence = .live
        snapshot.session.state.activity = .idle
        snapshot.session.state.startupBlocked = nil
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.interactions = []
        snapshot.inputs = []
        snapshot.turns = [
            Turn(
                id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
            )
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "run", at: ts),
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "usage_limit", message: Self.quotaMessage, at: ts),
        ]

        // Before snapshot arrives, summary state.error shows the fallback tail card.
        var summaryRow = h.row
        summaryRow.summary.state.activity = .idle
        summaryRow.summary.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        summaryRow.summary.pendingInteractions = 0
        summaryRow.background = nil
        h.domain.replaceSessions([summaryRow], cursor: nil)
        await h.detail.refreshFromClient()
        #expect(h.detail.turns.isEmpty)
        #expect(h.detail.tailErrorDetails == Self.quotaDetails)

        // After subscribing to the failed turn with the matching inline error item, tail card hides.
        try await h.server.reply("session/subscribe", with: SubscribeResult.snapshot(.init(snapshot: snapshot)))
        try await h.server.reply(CoveOps.sessionSwitchHistory.name, with: SessionSwitchHistoryResult(items: []))
        await h.detail.subscribe()
        #expect(h.detail.header.dotState == .error)
        #expect(inlineErrorDetails(in: h.detail.turns) == [Self.quotaDetails])
        #expect(h.detail.tailErrorDetails == nil)

        // Intermediate state: turn_started arrives for the retry turn before session_updated clears state.error.
        let retryTurn = Turn(id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .running, startedAt: ts)
        let retryPrompt = userItem(id: "u-2", turn: "t-2", pos: 3, text: "try again", at: ts)
        for (offset, event) in [Event.turnStarted(retryTurn), .itemAdded(retryPrompt)].enumerated() {
            try await h.server.pushEvent(
                .init(
                    session: h.detail.sessionID,
                    epoch: snapshot.cursor.epoch,
                    seq: snapshot.cursor.seq + offset + 1,
                    event: event
                )
            )
        }
        while h.detail.turns.count < 2 {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(h.detail.turns.last?.id == "t-2")
        #expect(h.detail.turns.last?.status == .running)
        #expect(h.detail.header.dotState == .error)
        #expect(h.detail.header.errorMessage == Self.quotaMessage)
        #expect(inlineErrorDetails(in: h.detail.turns) == [Self.quotaDetails])
        #expect(h.detail.tailErrorDetails == nil)

        // Final state: session_updated clears state.error; the history turn keeps its card.
        var nextState = snapshot.session.state
        nextState.activity = .working
        nextState.error = nil
        try await h.server.pushEvent(
            .init(
                session: h.detail.sessionID,
                epoch: snapshot.cursor.epoch,
                seq: snapshot.cursor.seq + 3,
                event: .sessionUpdated(.init(state: nextState))
            )
        )
        while h.detail.header.dotState != .running {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(h.detail.header.dotState == .running)
        #expect(h.detail.tailErrorDetails == nil)
        #expect(inlineErrorDetails(in: h.detail.turns) == [Self.quotaDetails])
    }

    @Test func terminalFailedTurnWithoutInlineOrTailErrorExposesTurnFailureAndHeadline() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = nil
        snapshot.turns = [
            Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: .failed, startedAt: ts, endedAt: ts),
            Turn(
                id: "t-2", pos: 2, initiator: Actor(kind: .user), status: .failed,
                startedAt: ts, endedAt: ts,
                error: Turn.ErrorInfo(name: "provider_error", message: "Upstream returned 503")
            ),
        ]
        snapshot.items = [
            userItem(id: "u-1", turn: "t-1", pos: 1, text: "first", at: ts),
            userItem(id: "u-2", turn: "t-2", pos: 2, text: "second", at: ts),
        ]

        let view = project(snapshot)
        #expect(view.tailErrorDetails == nil)
        #expect(view.turns[0].turnFailure == TimelineTurnFailure(name: "", message: ""))
        #expect(
            view.turns[1].turnFailure == TimelineTurnFailure(name: "provider_error", message: "Upstream returned 503"))
        #expect(SessionProjector.turnFailureSentence(name: "", message: "") == "This turn failed")
        #expect(SessionProjector.turnFailureSentence(name: "usage_limit", message: "usage_limit") == "This turn failed")
        #expect(
            SessionProjector.turnFailureSentence(name: "provider_error", message: "Upstream returned 503\ntrace")
                == "This turn failed: Upstream returned 503")
        #expect(
            SessionProjector.turnFailureSentence(name: "agent_exited", message: "the agent exited")
                == "Couldn't continue: the process quit unexpectedly")
    }

    // MARK: - Helpers

    private func baseSnapshot() throws -> SessionSnapshot {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try #require(fixture.abpSnapshots.min { $0.key < $1.key }?.value)
        snapshot.session.archivedAt = nil
        snapshot.session.state.presence = .live
        snapshot.session.state.startupBlocked = nil
        snapshot.session.state.background = nil
        snapshot.session.state.subagents = nil
        snapshot.interactions = []
        snapshot.inputs = []
        return snapshot
    }

    private func project(
        _ snapshot: SessionSnapshot,
        localSending: [SendingMessageProjection] = []
    ) -> ProjectedSessionDetail {
        SessionProjector.project(
            domainID: "fixture-hub",
            sessionID: snapshot.session.id,
            snapshot: snapshot,
            coveSession: nil,
            status: nil,
            streamedTexts: [:],
            localSending: localSending,
            deviceName: "Fixture",
            deviceOnline: true,
            domainReachable: true
        )
    }

    private func userItem(id: String, turn: String, pos: Int, text: String, at ts: Timestamp) -> Item {
        Item(
            id: id,
            turn: turn,
            pos: pos,
            rev: 1,
            actor: Actor(kind: .user),
            createdAt: ts,
            final: true,
            fallback: text,
            body: .userMessage(ItemBody.UserMessage(text: text, origin: .client)),
            source: ItemSource(decoder: "claude-code", decoderVersion: "1.3.9", channel: "transcript")
        )
    }

    private func errorItem(
        id: String,
        turn: String,
        pos: Int,
        name: String,
        message: String,
        at ts: Timestamp,
        actor: Actor = Actor(kind: .system),
        hidden: Bool? = nil
    ) -> Item {
        Item(
            id: id,
            turn: turn,
            pos: pos,
            rev: 1,
            actor: actor,
            createdAt: ts,
            final: true,
            hidden: hidden,
            fallback: message,
            body: .error(ItemBody.ErrorBody(name: name, message: message)),
            source: ItemSource(decoder: "claude-code", decoderVersion: "1.3.9", channel: "transcript")
        )
    }

    private func inlineErrorDetails(in turns: [TimelineTurn]) -> [String] {
        turns.flatMap(\.items).compactMap { item in
            if case .error(_, let name, let message) = item {
                return SessionProjector.errorDetails(name: name, message: message)
            }
            return nil
        }
    }
}

import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Regression checks for iOS session error card deduplication (`design/states.md` §1).
@Suite("Session error cards", .timeLimit(.minutes(1)))
struct SessionErrorCardTests {
    private static let quotaMessage = "You've hit your limit · resets 5pm (UTC)"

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
        #expect(view.header.errorMessage == Self.quotaMessage)
        #expect(inlineErrorMessages(in: view.turns) == [Self.quotaMessage])
        #expect(view.tailErrorMessage == nil)
    }

    @Test func runningTurnWithStateErrorShowsTailCard() throws {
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
        #expect(inlineErrorMessages(in: view.turns).isEmpty)
        #expect(view.tailErrorMessage == Self.quotaMessage)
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
        #expect(view.header.errorMessage == nil)
        #expect(view.tailErrorMessage == nil)
        #expect(view.turns.count == 2)
        #expect(inlineErrorMessages(in: [view.turns[0]]) == [Self.quotaMessage])
        #expect(inlineErrorMessages(in: [view.turns[1]]).isEmpty)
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
        #expect(preSubscribe.tailErrorMessage == Self.quotaMessage)

        // Subscribed snapshot with state.error and no loaded turns.
        var snapshot = try baseSnapshot()
        snapshot.session.state.activity = .idle
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = []
        snapshot.items = []

        let emptySnapshot = project(snapshot)
        #expect(emptySnapshot.turns.isEmpty)
        #expect(emptySnapshot.header.dotState == .error)
        #expect(emptySnapshot.tailErrorMessage == Self.quotaMessage)
    }

    @Test func failedTurnWithoutMatchingInlineErrorKeepsTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        let exitMessage = "the agent exited"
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
        #expect(inlineErrorMessages(in: noInline.turns).isEmpty)
        #expect(noInline.tailErrorMessage == exitMessage)

        // Failed turn with a different inline error still shows the current session error in tail.
        snapshot.items.append(
            errorItem(id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "transient 502", at: ts)
        )
        let differentInline = project(snapshot)
        #expect(inlineErrorMessages(in: differentInline.turns) == ["transient 502"])
        #expect(differentInline.tailErrorMessage == exitMessage)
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
        #expect(inlineErrorMessages(in: intermediate.turns) == [Self.quotaMessage])
        #expect(intermediate.tailErrorMessage == nil)

        // If the running retry turn has its own error item, do not hide the current session error.
        var withRunningError = snapshot
        withRunningError.items.append(
            errorItem(id: "error-t-2", turn: "t-2", pos: 4, name: "api_error", message: "transient 502", at: ts)
        )
        #expect(project(withRunningError).tailErrorMessage == Self.quotaMessage)

        // If the preceding failed turn showed a different error, keep the tail card.
        var withDifferentPrevious = snapshot
        withDifferentPrevious.items[1] = errorItem(
            id: "error-t-1", turn: "t-1", pos: 2, name: "api_error", message: "earlier error", at: ts
        )
        #expect(project(withDifferentPrevious).tailErrorMessage == Self.quotaMessage)
    }

    @Test func earlierFailedTurnDoesNotHideTailCardAfterLaterTurn() throws {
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
        #expect(view.tailErrorMessage == repeatedMessage)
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
        #expect(view.tailErrorMessage == nil)
    }

    @Test func waitingOrArchivedSessionHidesTailCard() throws {
        var snapshot = try baseSnapshot()
        let ts = snapshot.session.createdAt
        snapshot.session.state.activity = .waiting
        snapshot.session.state.error = SessionState.ErrorInfo(name: "usage_limit", message: Self.quotaMessage)
        snapshot.turns = []
        snapshot.items = []
        #expect(project(snapshot).tailErrorMessage == nil)

        snapshot.session.state.activity = .idle
        snapshot.session.archivedAt = ts
        #expect(project(snapshot).tailErrorMessage == nil)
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
        #expect(h.detail.tailErrorMessage == Self.quotaMessage)

        // After subscribing to the failed turn with the matching inline error item, tail card hides.
        try await h.server.reply("session/subscribe", with: SubscribeResult.snapshot(.init(snapshot: snapshot)))
        try await h.server.reply(CoveOps.sessionSwitchHistory.name, with: SessionSwitchHistoryResult(items: []))
        await h.detail.subscribe()
        #expect(h.detail.header.dotState == .error)
        #expect(inlineErrorMessages(in: h.detail.turns) == [Self.quotaMessage])
        #expect(h.detail.tailErrorMessage == nil)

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
        #expect(inlineErrorMessages(in: h.detail.turns) == [Self.quotaMessage])
        #expect(h.detail.tailErrorMessage == nil)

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
        #expect(h.detail.tailErrorMessage == nil)
        #expect(inlineErrorMessages(in: h.detail.turns) == [Self.quotaMessage])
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
        at ts: Timestamp
    ) -> Item {
        Item(
            id: id,
            turn: turn,
            pos: pos,
            rev: 1,
            actor: Actor(kind: .system),
            createdAt: ts,
            final: true,
            fallback: message,
            body: .error(ItemBody.ErrorBody(name: name, message: message)),
            source: ItemSource(decoder: "claude-code", decoderVersion: "1.3.9", channel: "transcript")
        )
    }

    private func inlineErrorMessages(in turns: [TimelineTurn]) -> [String] {
        turns.flatMap(\.items).compactMap { item in
            if case .error(_, let message) = item { return message }
            return nil
        }
    }
}

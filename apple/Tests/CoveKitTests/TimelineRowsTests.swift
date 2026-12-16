import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Regression tests for iOS failed/unconfirmed send placement in timeline order (`design/components.md` §6,
/// `design/states.md` §1).
@Suite("Timeline rows", .timeLimit(.minutes(1)))
struct TimelineRowsTests {
    @Test func unconfirmedInputsFromEarlierStayBeforeNewerTurnAndAllowWorkingTail() throws {
        var snapshot = try baseSnapshot(agentID: "codex", agentName: "Codex")
        let t042510 = Timestamp(rawValue: "2026-12-17T04:25:10.000Z")
        let t042521 = Timestamp(rawValue: "2026-12-17T04:25:21.000Z")
        let t042700 = Timestamp(rawValue: "2026-12-17T04:27:00.000Z")
        snapshot.session.state.activity = .working
        snapshot.session.state.since = t042700
        snapshot.session.state.error = nil
        snapshot.session.queuePaused = nil
        snapshot.turns = [
            Turn(id: "t-new", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: t042700)
        ]
        snapshot.items = [
            userItem(id: "u-new", turn: "t-new", pos: 1, text: "resumed prompt", inputID: "inp-new", at: t042700)
        ]
        snapshot.inputs = [
            PendingInput(
                id: "old-1", rev: 2, kind: .prompt, parts: [.text("first timed out")], state: .unknown,
                error: .init(name: "timed_out", message: "No receipt within 15s"),
                createdAt: t042510, updatedAt: t042510),
            PendingInput(
                id: "old-2", rev: 2, kind: .prompt, parts: [.text("second timed out")], state: .unknown,
                error: .init(name: "timed_out", message: "No receipt within 15s"),
                createdAt: t042521, updatedAt: t042521),
        ]

        let projected = project(snapshot)
        #expect(projected.turns.map(\.id) == ["t-new"])
        #expect(projected.header.isWorking)

        let rows = TimelineRows(turns: projected.turns, messages: projected.sendingMessages)
        #expect(rows.map(\.id) == ["input-old-1", "input-old-2", "input-inp-new"])
        #expect(rows.lastRowID == "input-inp-new")
        #expect(!rows.endsWithFailure)

        guard case .pending(let first) = rows[0],
            case .pending(let second) = rows[1],
            case .turn(let turnIndex, let turn) = rows[2]
        else {
            Issue.record("Expected two historical pending rows followed by the newer turn")
            return
        }
        #expect(turnIndex == 0 && turn.id == "t-new")
        #expect(first.failure?.sentence == "Couldn't confirm Codex received it")
        #expect(first.failure?.details == "timed_out\nNo receipt within 15s")
        #expect(second.failure?.sentence == "Couldn't confirm Codex received it")
        #expect(second.failure?.details == "timed_out\nNo receipt within 15s")
    }

    @Test func failedInputsInterleaveBetweenTurnsWhilePreservingAuthoritativeTurnIndices() {
        let turns = [
            makeTurn(id: "t-0", pos: 1, at: "2026-12-17T04:20:00.000Z"),
            makeTurn(id: "t-1", pos: 2, at: "2026-12-17T04:27:00.000Z"),
            makeTurn(id: "t-2", pos: 3, at: "2026-12-17T04:30:00.000Z"),
        ]
        let fail = SessionFailure(action: .send, reason: .unconfirmed(agent: "Codex"), details: "timed_out")
        let messages = [
            // Out-of-order timestamps in the same gap must still sort chronologically.
            SendingMessageProjection(
                id: "m-2", text: "second", timestampISO: "2026-12-17T04:25:21.000Z", failure: fail),
            SendingMessageProjection(id: "m-1", text: "first", timestampISO: "2026-12-17T04:25:10.000Z", failure: fail),
            SendingMessageProjection(
                id: "m-tie-a", text: "tie a", timestampISO: "2026-12-17T04:25:10.000Z", failure: fail),
            SendingMessageProjection(
                id: "m-latest", text: "latest failed", timestampISO: "2026-12-17T04:31:00.000Z", failure: fail),
        ]

        let rows = TimelineRows(turns: turns, messages: messages)
        #expect(
            rows.map(\.id) == [
                "turn-t-0",
                "input-m-1",
                "input-m-tie-a",
                "input-m-2",
                "turn-t-1",
                "turn-t-2",
                "input-m-latest",
            ])
        let turnIndices = rows.compactMap { row -> (String, Int)? in
            guard case .turn(let index, let turn) = row else { return nil }
            return (turn.id, index)
        }
        #expect(turnIndices.map(\.0) == ["t-0", "t-1", "t-2"])
        #expect(turnIndices.map(\.1) == [0, 1, 2])
        #expect(rows.lastRowID == "input-m-latest")
        #expect(rows.endsWithFailure)
    }

    @Test func inFlightSendsAlwaysStayAtTheEndRegardlessOfClockSkew() throws {
        let turns = [
            makeTurn(id: "t-1", pos: 1, at: "2026-12-17T04:27:00.000Z")
        ]
        let fail = SessionFailure(action: .send, reason: .unconfirmed(agent: "Codex"), details: "timed_out")
        let messages = [
            // Client clock behind hub clock must not push an in-flight bubble above confirmed turns or old failures.
            SendingMessageProjection(id: "in-flight-1", text: "sending now", timestampISO: "2026-12-17T04:24:00.000Z"),
            SendingMessageProjection(
                id: "old-fail", text: "earlier fail", timestampISO: "2026-12-17T04:25:10.000Z", failure: fail),
            SendingMessageProjection(id: "in-flight-2", text: "sending next", timestampISO: "2026-12-17T04:28:00.000Z"),
        ]

        let rows = TimelineRows(turns: turns, messages: messages)
        #expect(rows.map(\.id) == ["input-old-fail", "turn-t-1", "input-in-flight-1", "input-in-flight-2"])
        #expect(rows.lastRowID == "input-in-flight-2")
        #expect(!rows.endsWithFailure)

        // Desktop parity case: turn at 09:00, sending at 09:02 listed before unknown at 09:01.
        let desktopRows = TimelineRows(
            turns: [makeTurn(id: "t-0900", pos: 1, at: "2026-12-11T09:00:00.000Z")],
            messages: [
                SendingMessageProjection(id: "later", text: "sending", timestampISO: "2026-12-11T09:02:00.000Z"),
                SendingMessageProjection(
                    id: "earlier", text: "uncertain", timestampISO: "2026-12-11T09:01:00.000Z", failure: fail),
            ])
        #expect(desktopRows.map(\.id) == ["turn-t-0900", "input-earlier", "input-later"])
        #expect(!desktopRows.endsWithFailure)

        // Startup queued first prompt stays at the end with failure == nil.
        var starting = try baseSnapshot(agentID: "codex", agentName: "Codex")
        let bootAt = Timestamp(rawValue: "2026-12-17T04:27:00.000Z")
        starting.session.state.presence = .starting
        starting.session.state.activity = .idle
        starting.session.queuePaused = nil
        starting.turns = []
        starting.items = []
        starting.inputs = [
            PendingInput(
                id: "boot", rev: 1, kind: .prompt, parts: [.text("hello")], state: .queued, position: 1,
                createdAt: bootAt, updatedAt: bootAt)
        ]
        let bootView = project(starting)
        let bootRows = TimelineRows(turns: bootView.turns, messages: bootView.sendingMessages)
        #expect(bootRows.map(\.id) == ["input-boot"])
        #expect(!bootRows.endsWithFailure)
    }

    @Test func timestampRulesHandleFormatsTiesFallbacksAndNonMonotonicTurns() {
        let fail = SessionFailure(action: .send, reason: .hubNoReply)

        // Equal instant across Z, .000Z, and +08:00 places the failure after the equal turn (strict `>`).
        let formatTurns = [
            makeTurn(id: "t-eq", pos: 1, at: "2026-12-17T04:25:10Z"),
            makeTurn(id: "t-after", pos: 2, at: "2026-12-17T12:27:00+08:00"),
        ]
        let formatRows = TimelineRows(
            turns: formatTurns,
            messages: [
                SendingMessageProjection(
                    id: "eq-ms", text: "same instant", timestampISO: "2026-12-17T04:25:10.000Z", failure: fail),
                SendingMessageProjection(
                    id: "eq-tz", text: "same tz", timestampISO: "2026-12-17T12:25:10+08:00", failure: fail),
            ])
        #expect(formatRows.map(\.id) == ["turn-t-eq", "input-eq-ms", "input-eq-tz", "turn-t-after"])

        // Unparseable or empty failure timestamp falls back after all turns (before in-flight), never to index 0.
        let fallbackRows = TimelineRows(
            turns: [
                makeTurn(id: "t-1", pos: 1, at: "2026-12-17T04:20:00.000Z"),
                makeTurn(id: "t-2", pos: 2, at: "2026-12-17T04:27:00.000Z"),
            ],
            messages: [
                SendingMessageProjection(id: "bad-ts", text: "no time", timestampISO: "", failure: fail),
                SendingMessageProjection(id: "invalid-ts", text: "bad time", timestampISO: "not-a-date", failure: fail),
                SendingMessageProjection(
                    id: "dated-tail", text: "late", timestampISO: "2026-12-17T04:29:00.000Z", failure: fail),
                SendingMessageProjection(id: "sending", text: "now", timestampISO: "2026-12-17T04:30:00.000Z"),
            ])
        #expect(
            fallbackRows.map(\.id) == [
                "turn-t-1",
                "turn-t-2",
                "input-dated-tail",
                "input-bad-ts",
                "input-invalid-ts",
                "input-sending",
            ])

        // Leading userMessage timestamp wins over startedAtISO; wake turns with a later steered user message keep startedAtISO.
        let leadingUserTurn = TimelineTurn(
            id: "t-user",
            position: 1,
            status: .completed,
            startedAtISO: "2026-12-17T04:27:05.000Z",
            items: [
                .userMessage(
                    id: "u-1", text: "prompt", origin: .you(deviceName: nil), attachments: [],
                    timestampISO: "2026-12-17T04:27:00.000Z")
            ],
            hasUserMessage: true
        )
        let wakeWithSteer = TimelineTurn(
            id: "t-wake",
            position: 2,
            status: .completed,
            startedAtISO: "2026-12-17T04:24:00.000Z",
            items: [
                .agentMessage(id: "a-1", text: "woke up", isStreaming: false),
                .userMessage(
                    id: "u-steer", text: "steered", origin: .you(deviceName: nil), attachments: [],
                    timestampISO: "2026-12-17T04:26:00.000Z"),
            ],
            hasUserMessage: true
        )
        let wakeRows = TimelineRows(
            turns: [wakeWithSteer, leadingUserTurn],
            messages: [
                SendingMessageProjection(
                    id: "between", text: "mid", timestampISO: "2026-12-17T04:25:00.000Z", failure: fail),
                SendingMessageProjection(
                    id: "after-user", text: "just after", timestampISO: "2026-12-17T04:27:02.000Z", failure: fail),
            ])
        #expect(wakeRows.map(\.id) == ["turn-t-wake", "input-between", "turn-t-user", "input-after-user"])

        // Non-monotonic turns and turns with missing timestamps preserve authoritative turn order and indices.
        let skewedTurns = [
            makeTurn(id: "t-a", pos: 1, at: "2026-12-17T04:20:00.000Z"),
            makeTurn(id: "t-missing", pos: 2, at: ""),
            makeTurn(id: "t-skewed-hi", pos: 3, at: "2026-12-17T04:28:00.000Z"),
            makeTurn(id: "t-skewed-lo", pos: 4, at: "2026-12-17T04:22:00.000Z"),
        ]
        let skewedRows = TimelineRows(
            turns: skewedTurns,
            messages: [
                SendingMessageProjection(
                    id: "m-25", text: "mid", timestampISO: "2026-12-17T04:25:00.000Z", failure: fail)
            ])
        #expect(
            skewedRows.map(\.id) == [
                "turn-t-a", "turn-t-missing", "input-m-25", "turn-t-skewed-hi", "turn-t-skewed-lo",
            ])
        let skewedTurnIndices = skewedRows.compactMap { row -> Int? in
            guard case .turn(let idx, _) = row else { return nil }
            return idx
        }
        #expect(skewedTurnIndices == [0, 1, 2, 3])
    }

    @Test func fastPathWithNoFailuresPreservesOrderAndTailSemantics() {
        let empty = TimelineRows(turns: [], messages: [])
        #expect(empty.isEmpty)
        #expect(empty.lastRowID == nil)
        #expect(!empty.endsWithFailure)

        let turns = [
            makeTurn(id: "t-1", pos: 1, at: "2026-12-17T04:20:00.000Z"),
            makeTurn(id: "t-2", pos: 2, at: "2026-12-17T04:27:00.000Z"),
        ]
        let turnsOnly = TimelineRows(turns: turns, messages: [])
        #expect(turnsOnly.map(\.id) == ["turn-t-1", "turn-t-2"])
        #expect(turnsOnly.lastRowID == "turn-t-2")
        #expect(!turnsOnly.endsWithFailure)

        let withInFlight = TimelineRows(
            turns: turns,
            messages: [SendingMessageProjection(id: "live", text: "now", timestampISO: "2026-12-17T04:19:00.000Z")])
        #expect(withInFlight.map(\.id) == ["turn-t-1", "turn-t-2", "input-live"])
        #expect(withInFlight.lastRowID == "input-live")
        #expect(!withInFlight.endsWithFailure)
    }

    @Test func paginationRepositionsEarlierFailuresAndAnchorsReadingHistory() {
        let fail = SessionFailure(action: .send, reason: .unconfirmed(agent: "Codex"), details: "timed_out")
        let pending = [
            SendingMessageProjection(
                id: "old-1", text: "first", timestampISO: "2026-12-17T04:25:10.000Z", failure: fail),
            SendingMessageProjection(
                id: "old-2", text: "second", timestampISO: "2026-12-17T04:25:21.000Z", failure: fail),
        ]
        let t2 = makeTurn(id: "t-2", pos: 3, at: "2026-12-17T04:27:00.000Z")

        // Before older history loads: failures sit at the top of the loaded tail above t-2.
        let tailPage = TimelineRows(turns: [t2], messages: pending)
        #expect(tailPage.map(\.id) == ["input-old-1", "input-old-2", "turn-t-2"])
        #expect(tailPage.anchorTurnPosition(forRowID: "input-old-1") == 3)
        #expect(tailPage.anchorTurnPosition(forRowID: "turn-t-2") == 3)

        // After older history loads: failures settle between t-1 and t-2 with authoritative turn indices.
        let t0 = makeTurn(id: "t-0", pos: 1, at: "2026-12-17T04:20:00.000Z")
        let t1 = makeTurn(id: "t-1", pos: 2, at: "2026-12-17T04:24:00.000Z")
        let fullHistory = TimelineRows(turns: [t0, t1, t2], messages: pending)
        #expect(fullHistory.map(\.id) == ["turn-t-0", "turn-t-1", "input-old-1", "input-old-2", "turn-t-2"])
        #expect(fullHistory.anchorTurnPosition(forRowID: "input-old-1") == 2)
        #expect(fullHistory.anchorTurnPosition(forRowID: "input-old-2") == 2)
    }

    @Test func lateConfirmationDeduplicatesPendingInputAndKeepsStableRowID() throws {
        var snapshot = try baseSnapshot(agentID: "codex", agentName: "Codex")
        let t042510 = Timestamp(rawValue: "2026-12-17T04:25:10.000Z")
        let t042521 = Timestamp(rawValue: "2026-12-17T04:25:21.000Z")
        let t042700 = Timestamp(rawValue: "2026-12-17T04:27:00.000Z")
        snapshot.session.queuePaused = QueuePaused(inputID: "old-1", reason: .deliveryUnknown)
        snapshot.turns = [
            Turn(
                id: "t-new", pos: 2, initiator: Actor(kind: .user), status: .completed, startedAt: t042700,
                endedAt: t042700)
        ]
        snapshot.items = [
            userItem(id: "u-new", turn: "t-new", pos: 2, text: "newer", inputID: "inp-new", at: t042700)
        ]
        snapshot.inputs = [
            PendingInput(
                id: "old-1", rev: 2, kind: .prompt, parts: [.text("first")], state: .unknown,
                error: .init(name: "timed_out", message: "No receipt within 15s"),
                createdAt: t042510, updatedAt: t042510),
            PendingInput(
                id: "old-2", rev: 2, kind: .prompt, parts: [.text("second")], state: .unknown,
                error: .init(name: "timed_out", message: "No receipt within 15s"),
                createdAt: t042521, updatedAt: t042521),
        ]

        let before = project(snapshot)
        #expect(before.sendingMessages.first { $0.id == "old-1" }?.retryRevision == 2)
        #expect(before.sendingMessages.first { $0.id == "old-2" }?.retryRevision == nil)
        #expect(
            TimelineRows(turns: before.turns, messages: before.sendingMessages).map(\.id) == [
                "input-old-1", "input-old-2", "input-inp-new",
            ])

        // Late confirmation arrives for old-1 (even before input_updated removes it from snapshot.inputs).
        snapshot.turns.insert(
            Turn(
                id: "t-old-1", pos: 1, initiator: Actor(kind: .user), input: "old-1", status: .completed,
                startedAt: t042510, endedAt: t042510),
            at: 0
        )
        snapshot.items.insert(
            userItem(id: "u-old-1", turn: "t-old-1", pos: 1, text: "first", inputID: "old-1", at: t042510),
            at: 0
        )
        snapshot.session.queuePaused = nil

        let after = project(snapshot)
        let afterRows = TimelineRows(turns: after.turns, messages: after.sendingMessages)
        #expect(afterRows.map(\.id) == ["input-old-1", "input-old-2", "input-inp-new"])
        #expect(Set(afterRows.map(\.id)).count == afterRows.count)
        guard case .turn(0, let confirmedTurn) = afterRows[0],
            case .pending(let remainingFailure) = afterRows[1]
        else {
            Issue.record("Expected old-1 to become a confirmed turn and old-2 to remain a historical failure")
            return
        }
        #expect(confirmedTurn.id == "t-old-1" && confirmedTurn.scrollID == "input-old-1")
        #expect(remainingFailure.id == "old-2" && remainingFailure.failure != nil)

        // Even if only Turn.input matched alongside a visible user_message without inputID, do not duplicate row IDs.
        snapshot.items[0] = userItem(id: "u-old-1", turn: "t-old-1", pos: 1, text: "first", inputID: nil, at: t042510)
        let matchedByTurn = project(snapshot)
        let matchedByTurnRows = TimelineRows(turns: matchedByTurn.turns, messages: matchedByTurn.sendingMessages)
        #expect(matchedByTurnRows.map(\.id) == ["input-old-1", "input-old-2", "input-inp-new"])
        #expect(Set(matchedByTurnRows.map(\.id)).count == matchedByTurnRows.count)

        // While turn_started arrived with Turn.input before its user_message item, row IDs still stay unique.
        snapshot.items.remove(at: 0)
        let turnWithoutMessage = project(snapshot)
        let turnWithoutMessageRows = TimelineRows(
            turns: turnWithoutMessage.turns, messages: turnWithoutMessage.sendingMessages)
        #expect(Set(turnWithoutMessageRows.map(\.id)).count == turnWithoutMessageRows.count)
        #expect(turnWithoutMessage.sendingMessages.contains { $0.id == "old-1" })
    }

    @Test @MainActor func localFailuresRecordSendTimestampsAndStayBeforeLaterTurns() async throws {
        let clock = TestClock(try #require(TimeFormatter.parseISO8601("2026-12-07T01:50:10.000Z")))
        let harness = await DetailHarness.connected(now: { clock.now })
        let detail = harness.detail
        // Sample snapshot in DetailHarness has turn t-1 at 2026-12-07T01:55:00.000Z.
        #expect(detail.turns.map(\.startedAtISO) == ["2026-12-07T01:55:00.000Z"])

        // Two messages sent during a hub outage before t-1's timestamp fail once the silent period ends.
        harness.domainModel.apply(.stateChanged(.disconnected))
        await detail.refreshFromClient()
        detail.draftText = "first offline"
        await detail.sendCurrentDraft()

        clock.now = try #require(TimeFormatter.parseISO8601("2026-12-07T01:50:21.000Z"))
        detail.draftText = "second offline"
        await detail.sendCurrentDraft()

        await detail.silentPeriodEnded()
        let first = try #require(detail.sendingMessages.first { $0.text == "first offline" })
        let second = try #require(detail.sendingMessages.first { $0.text == "second offline" })
        #expect(first.timestampISO == "2026-12-07T01:50:10.000Z")
        #expect(second.timestampISO == "2026-12-07T01:50:21.000Z")
        #expect(first.failure?.reason == .hubNoReply)
        #expect(second.failure?.reason == .hubNoReply)

        // Both historical local failures sit before the later confirmed turn t-1.
        let rows = TimelineRows(turns: detail.turns, messages: detail.sendingMessages)
        #expect(rows.map(\.id) == [first.scrollID, second.scrollID, "input-accepted"])
        #expect(rows.lastRowID == "input-accepted")
        #expect(!rows.endsWithFailure)

        // A later local rejection at 01:56:00 stays at the bottom after t-1 and suppresses Working.
        harness.domainModel.apply(.stateChanged(.connected))
        await detail.refreshFromClient()
        detail.deleteUnsent(id: first.id)
        detail.deleteUnsent(id: second.id)
        await harness.server.setRejectPrompts(true)
        clock.now = try #require(TimeFormatter.parseISO8601("2026-12-07T01:56:00.000Z"))
        detail.draftText = "later offline"
        await detail.sendCurrentDraft()

        let later = try #require(detail.sendingMessages.first { $0.text == "later offline" })
        #expect(later.timestampISO == "2026-12-07T01:56:00.000Z")
        let afterRows = TimelineRows(turns: detail.turns, messages: detail.sendingMessages)
        #expect(afterRows.map(\.id) == ["input-accepted", later.scrollID])
        #expect(afterRows.lastRowID == later.scrollID)
        #expect(afterRows.endsWithFailure)
        await harness.client.disconnect()
    }

    @Test @MainActor func sessionModelPaginationAndUnknownResendKeepHistoricalPlacement() async throws {
        // SessionMockServer has t-0 at 2026-12-06T00:00:00Z (pos 1) and t-1 at 2026-12-07T01:55:00Z (pos 2).
        let at = Timestamp(rawValue: "2026-12-06T12:00:00.000Z")
        let paused = PendingInput(
            id: "old-unknown", rev: 3, kind: .prompt, parts: [.text("midway failure")], state: .unknown,
            error: .init(name: "timed_out", message: "No receipt within 15s"),
            createdAt: at, updatedAt: at)
        let harness = await DetailHarness.connected(paused: paused)
        let detail = harness.detail

        // Before pagination: t-1 (Dec 7) is loaded, so old-unknown (Dec 6 12:00) sits above it.
        let beforePage = TimelineRows(turns: detail.turns, messages: detail.sendingMessages)
        #expect(beforePage.map(\.id) == ["input-old-unknown", "input-accepted"])
        #expect(beforePage.lastRowID == "input-accepted")
        #expect(!beforePage.endsWithFailure)
        #expect(beforePage.anchorTurnPosition(forRowID: "input-old-unknown") == 2)

        // Retry policy for unknown input sends input/resume (never a second session/prompt) and keeps placement/details.
        let bubble = try #require(detail.sendingMessages.first { $0.id == "old-unknown" })
        #expect(detail.awaitingResend && detail.canResend(bubble))
        #expect(bubble.failure?.details == "timed_out\nNo receipt within 15s")
        await detail.resendUnsent(id: bubble.id)
        #expect(
            await harness.server.retries == [
                InputResumeParams(session: detail.sessionID, retry: .init(inputID: "old-unknown", expectedRev: 3))
            ])
        #expect(await harness.server.promptInputIDs.isEmpty)
        let afterResend = TimelineRows(turns: detail.turns, messages: detail.sendingMessages)
        #expect(afterResend.map(\.id) == ["input-old-unknown", "input-accepted"])

        // Loading older history prepends t-0 (Dec 6 00:00), placing old-unknown between t-0 and t-1.
        await detail.loadOlderHistory()
        let afterPage = TimelineRows(turns: detail.turns, messages: detail.sendingMessages)
        #expect(afterPage.map(\.id) == ["turn-t-0", "input-old-unknown", "input-accepted"])
        #expect(afterPage.anchorTurnPosition(forRowID: "input-old-unknown") == 1)
        let turnIndices = afterPage.compactMap { row -> (String, Int)? in
            guard case .turn(let idx, let turn) = row else { return nil }
            return (turn.id, idx)
        }
        #expect(turnIndices.map(\.0) == ["t-0", "t-1"])
        #expect(turnIndices.map(\.1) == [0, 1])
        await harness.client.disconnect()
    }

    @Test func localFailureDeduplicatesWhenHubTracksOrConfirmsSameInput() throws {
        var snapshot = try baseSnapshot(agentID: "codex", agentName: "Codex")
        let t0425 = Timestamp(rawValue: "2026-12-17T04:25:10.000Z")
        let t0427 = Timestamp(rawValue: "2026-12-17T04:27:00.000Z")
        snapshot.turns = [
            Turn(
                id: "t-new", pos: 2, initiator: Actor(kind: .user), status: .completed, startedAt: t0427, endedAt: t0427
            )
        ]
        snapshot.items = [
            userItem(id: "u-new", turn: "t-new", pos: 2, text: "newer", inputID: "inp-new", at: t0427)
        ]
        let localFail = SendingMessageProjection(
            id: "local-1",
            text: "timed out locally",
            timestampISO: t0425.rawValue,
            failure: SessionFailure(action: .send, reason: .hubNoReply, details: "timed_out")
        )

        // While only local, it sits before the later turn by its local send timestamp.
        let localOnly = project(snapshot, localSending: [localFail])
        #expect(
            TimelineRows(turns: localOnly.turns, messages: localOnly.sendingMessages).map(\.id) == [
                "input-local-1", "input-inp-new",
            ])

        // Once the hub tracks the same input ID as unknown, only the hub's pending copy appears.
        snapshot.inputs = [
            PendingInput(
                id: "local-1", rev: 1, kind: .prompt, parts: [.text("timed out locally")], state: .unknown,
                error: .init(name: "timed_out", message: "No receipt within 15s"),
                createdAt: t0425, updatedAt: t0425)
        ]
        let hubTracked = project(snapshot, localSending: [localFail])
        #expect(hubTracked.sendingMessages.count == 1)
        #expect(hubTracked.sendingMessages.first?.failure?.sentence == "Couldn't confirm Codex received it")
        #expect(
            TimelineRows(turns: hubTracked.turns, messages: hubTracked.sendingMessages).map(\.id) == [
                "input-local-1", "input-inp-new",
            ])

        // Once late confirmation yields a user_message with inputID == "local-1", both pending copies drop.
        snapshot.turns.insert(
            Turn(
                id: "t-old", pos: 1, initiator: Actor(kind: .user), input: "local-1", status: .completed,
                startedAt: t0425, endedAt: t0425),
            at: 0)
        snapshot.items.insert(
            userItem(id: "u-old", turn: "t-old", pos: 1, text: "timed out locally", inputID: "local-1", at: t0425),
            at: 0)
        let confirmed = project(snapshot, localSending: [localFail])
        #expect(confirmed.sendingMessages.isEmpty)
        #expect(
            TimelineRows(turns: confirmed.turns, messages: confirmed.sendingMessages).map(\.id) == [
                "input-local-1", "input-inp-new",
            ])
    }

    // MARK: - Helpers

    private func baseSnapshot(agentID: String, agentName: String) throws -> SessionSnapshot {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try #require(fixture.abpSnapshots.min { $0.key < $1.key }?.value)
        snapshot.session.archivedAt = nil
        snapshot.session.agent = AgentInfo(id: agentID, name: agentName, support: .supported)
        snapshot.session.state.presence = .live
        snapshot.session.state.startupBlocked = nil
        snapshot.session.state.error = nil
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
            deviceName: "Mac mini",
            deviceOnline: true,
            domainReachable: true
        )
    }

    private func userItem(id: String, turn: String, pos: Int, text: String, inputID: String?, at ts: Timestamp) -> Item
    {
        Item(
            id: id,
            turn: turn,
            pos: pos,
            rev: 1,
            actor: Actor(kind: .user),
            createdAt: ts,
            final: true,
            fallback: text,
            body: .userMessage(ItemBody.UserMessage(text: text, inputID: inputID, origin: .client)),
            source: ItemSource(decoder: "codex", decoderVersion: "1", channel: "transcript")
        )
    }

    private func makeTurn(id: String, pos: Int, at iso: String) -> TimelineTurn {
        TimelineTurn(
            id: id,
            position: pos,
            status: .completed,
            startedAtISO: iso,
            endedAtISO: iso,
            items: [
                .userMessage(
                    id: "u-\(id)", text: "prompt \(id)", origin: .you(deviceName: nil), attachments: [],
                    timestampISO: iso)
            ],
            hasUserMessage: true
        )
    }
}

// Single-threaded fake clock mutated only between sequential awaits in tests.
private final class TestClock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}

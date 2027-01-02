import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Session Detail Model & Workspace Actions")
struct SessionDetailModelTests {
    @Test(arguments: [nil, false, true] as [Bool?], [false, true])
    @MainActor func forkRespectsArchiveAndAtTurn(_ atTurn: Bool?, _ archived: Bool) async {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 3, atTurn: atTurn, archived: archived)
        let detail = h.detail
        await detail.subscribe()
        #expect(detail.header.isArchived == archived)
        await detail.previewFork(at: "t-1")
        #expect((detail.activePreview != nil) == (!archived && atTurn == true))
        detail.activePreview = nil
        await detail.previewFork(at: "t-3")
        #expect((detail.activePreview != nil) == !archived)
        let requests = await h.server.receivedMethods.filter { $0 == "session/fork" }
        #expect(requests.count == (archived ? 0 : atTurn == true ? 2 : 1))
        await h.client.disconnect()
    }

    @Test func ownCommandsProduceSingleLinesAndOtherMessagesKeepTheirBubbles() async throws {
        var snapshot = await SessionMockServer().makeSampleSnapshot()
        snapshot.interactions = []
        func project(_ message: ItemBody.UserMessage, followedBy extra: ItemBody? = nil) throws -> TimelineTurn {
            var item = snapshot.items[0]
            item.body = .userMessage(message)
            snapshot.items = [item]
            if let extra {
                item.id = "result"
                item.pos += 1
                item.body = extra
                snapshot.items.append(item)
            }
            let detail = SessionProjector.project(
                domainID: "d", sessionID: snapshot.session.id, snapshot: snapshot, coveSession: nil,
                status: nil, streamedTexts: [:], deviceName: "Mac", deviceOnline: true, domainReachable: true)
            return try #require(detail.turns.first)
        }
        let ts = snapshot.items[0].createdAt.rawValue
        for (command, kind, text) in [
            ("/compact keep tests", "compact", ""), ("/clear", "clear", ""),
            (" /goal   fix tests ", "goal", "fix tests"), ("/goal", "goal", ""),
        ] {
            let turn = try project(
                .init(text: command, origin: .client),
                followedBy: kind == "compact" ? .compaction(.init(trigger: .manual)) : nil)
            #expect(turn.isCommand)
            #expect(!turn.hasUserMessage)
            #expect(turn.items == [.slashBanner(id: "u-1", kind: kind, text: text, timestampISO: ts)])
        }
        for message in [
            ItemBody.UserMessage(text: "/review", origin: .client), .init(text: "/goals", origin: .client),
            .init(text: "/clear", origin: .agent), .init(text: "/clear", delivery: .steer, origin: .client),
        ] {
            let turn = try project(message)
            #expect(turn.hasUserMessage)
            #expect(!turn.isCommand)
        }
    }

    @Test(arguments: [3, 47, 1003])
    @MainActor func firstForkSubscriptionCoversTheCopiedTurns(_ kept: Int) async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: kept)
        let detail = h.detail
        await detail.subscribe()
        await detail.previewFork(at: "t-\(kept)")
        let id = try #require(await detail.confirmFork())
        let child = SessionDetailModel(
            scopedID: ScopedSessionID(domainID: detail.domainID, sessionID: id),
            client: h.client, domainModel: h.domainModel)
        await child.subscribe()
        let requests = await h.server.subscriptions
        #expect(requests.map(\.session) == [detail.sessionID, id])
        #expect(requests.map(\.tailTurns) == [20, min(1000, max(20, kept))])
        #expect(child.turns.count == min(1000, kept))
        #expect(child.hasMoreBefore == (kept > 1000))
        #expect(!(await h.server.receivedMethods).contains("session/history"))
        await h.client.disconnect()
    }

    @Test @MainActor func failedConfirmConsumesItsPreviewOnce() async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 3)
        let detail = h.detail
        await detail.subscribe()
        await h.server.rejectHistoryConfirmations()
        await detail.previewRewind(to: "t-1")
        await detail.confirmRewind()
        #expect(detail.activePreview == nil)
        #expect(detail.failure?.action == .rewind)
        #expect(detail.turns.count == 3)
        #expect(detail.draftText.isEmpty)
        await detail.confirmRewind()
        #expect(await h.server.receivedMethods.filter { $0 == "session/rewind" }.count == 2)

        await detail.previewFork(at: "t-3")
        #expect(await detail.confirmFork() == nil)
        #expect(detail.activePreview == nil)
        #expect(detail.failure?.action == .fork)
        #expect(await detail.confirmFork() == nil)
        #expect(await h.server.receivedMethods.filter { $0 == "session/fork" }.count == 2)
        await h.client.disconnect()
    }

    @Test @MainActor func aPreviewOwnsTheHistoryActionsUntilDismissed() async {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 3)
        let detail = h.detail
        await detail.subscribe()
        await detail.previewRewind(to: "t-1")
        let rewind = detail.activePreview
        await detail.previewRewind(to: "t-2")
        await detail.previewFork(at: "t-3")
        #expect(detail.activePreview == rewind)
        detail.activePreview = nil
        await detail.previewFork(at: "t-3")
        let fork = detail.activePreview
        await detail.previewFork(at: "t-3")
        await detail.previewRewind(to: "t-2")
        #expect(detail.activePreview == fork)
        #expect(
            await h.server.receivedMethods.filter { $0 == "session/rewind" || $0 == "session/fork" }
                == ["session/rewind", "session/fork"])
        await h.client.disconnect()
    }

    @Test(arguments: ["", "unfinished"]) @MainActor
    func rewindKeepsTheTappedTurnAndTargetsTheNextConfirmedTurn(_ draft: String) async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 3)
        let detail = h.detail
        await detail.subscribe()
        detail.draftText = draft
        #expect(detail.rewindTarget(after: "t-1") == "t-2")
        #expect(detail.rewindTarget(after: "t-3") == nil)
        await detail.previewRewind(to: "t-3")
        #expect(detail.activePreview == nil)
        #expect(await h.server.rewindTargets.isEmpty)
        await detail.previewRewind(to: "t-1")
        #expect(await h.server.rewindTargets == ["t-2"])
        #expect(
            detail.activePreview
                == .rewind(
                    turnID: "t-1", token: "rw-tok", affectedTurnIDs: ["t-2", "t-3"],
                    canRestoreFiles: true, returnsText: "prompt t-2"))
        #expect(detail.rewindRestoresFiles)
        detail.rewindRestoresFiles = false
        await detail.confirmRewind()
        #expect(detail.draftText == (draft.isEmpty ? "prompt t-2" : draft))
        #expect(detail.turns.map(\.id) == ["t-1"])
        await h.client.disconnect()
    }

    @Test @MainActor func rewindSkipsNonPromptTurnsAndKeepsThemVisible() async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 9)
        var snapshot = try #require(await h.server.conversation)
        snapshot.items[1].body = .agentMessage(.init(text: "automatic reply"))
        snapshot.items[2].body = .userMessage(.init(text: "letter", origin: .agent))
        snapshot.items[3].body = .userMessage(.init(text: "adjust", delivery: .steer, origin: .client))
        snapshot.turns[4].wake = .init(kind: .background)
        snapshot.items[5].body = .userMessage(.init(text: "injected", origin: .system))
        snapshot.items[6].ext = [
            "_cove": .object(["from": .object(["kind": .string("agent"), "session": .string("other")])])
        ]
        snapshot.items[7].body = .userMessage(.init(text: "prompt t-8", delivery: .queued, origin: .client))
        snapshot.items[8].body = .agentMessage(.init(text: "automatic reply"))
        await h.server.setConversation(snapshot)
        let detail = h.detail
        await detail.subscribe()
        #expect(detail.rewindTarget(after: "t-8") == nil)
        #expect(detail.rewindTarget(after: "missing") == nil)
        #expect(detail.rewindTarget(after: "t-1") == "t-8")
        await detail.previewRewind(to: "t-1")
        #expect(await h.server.rewindTargets == ["t-8"])
        #expect(
            detail.activePreview
                == .rewind(
                    turnID: "t-1", token: "rw-tok", affectedTurnIDs: ["t-8", "t-9"],
                    canRestoreFiles: true, returnsText: "prompt t-8"))
        #expect(detail.activePreview?.dimmedTurnIDs(in: detail.turns) == ["t-8", "t-9"])
        await detail.confirmRewind()
        #expect(detail.turns.map(\.id) == (1...7).map { "t-\($0)" })
        #expect(detail.rewindTarget(after: "t-1") == nil)
        #expect(!detail.canFork(at: "t-8"))
        #expect(detail.draftText == "prompt t-8")
        await h.client.disconnect()
    }

    @Test @MainActor func rewindKeepsPagedHistoryVisibleUntilTheNewEpoch() async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 47)
        let detail = h.detail
        await detail.subscribe()
        await detail.loadOlderHistory()
        await detail.loadOlderHistory()
        try #require(detail.turns.count == 47)
        let kept = Array(detail.turns.dropLast(2))
        detail.expandedTurns = ["t-12"]
        await detail.previewRewind(to: "t-45")
        await detail.confirmRewind()
        #expect(detail.turns.count == kept.count)
        #expect(detail.turns.last?.id == "t-45")
        await detail.refreshFromClient()
        #expect(detail.turns.last?.id == "t-45")
        #expect(await h.server.subscriptions.count == 1)

        await h.server.showConversation(turns: 45, epoch: 2)
        await detail.handleEvent(.abpEvent(.resync(session: detail.sessionID, reason: .rewound, after: nil)))
        let requests = await h.server.subscriptions
        #expect(requests.map(\.tailTurns) == [20, 47])
        #expect(requests.last?.after == nil)
        #expect(detail.currentEpoch == 2)
        #expect(detail.turns.map(\.id) == kept.map(\.id))
        #expect(detail.expandedTurns == ["t-12"])
        #expect(!detail.hasMoreBefore)
        #expect(await h.server.receivedMethods.filter { $0 == "session/history" }.count == 2)
        await h.client.disconnect()
    }

    @Test @MainActor func rewindHidesAllRowsOfRemovedTurnsAndKeepsTheEngineSnapshot() async throws {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 2)
        var snapshot = try #require(await h.server.conversation)
        let example = await h.server.makeSampleSnapshot()
        for turn in snapshot.turns {
            var reply = example.items[1]
            reply.id = "reply-\(turn.id)"
            reply.turn = turn.id
            reply.pos = turn.pos + 2
            snapshot.items.append(reply)
            var permission = example.interactions[0]
            permission.id = "permission-\(turn.id)"
            permission.turn = turn.id
            permission.state = .cancelled
            snapshot.interactions.append(permission)
        }
        snapshot.folds = snapshot.turns.map { TurnFold(turn: $0.id, hiddenItems: 3, toolCounts: ["read": 3]) }
        await h.server.setConversation(snapshot)
        await h.detail.subscribe()
        let id = h.detail.sessionID
        let before = try #require(await h.client.sessionSnapshot(for: id))
        try #require(before.items.count == 4 && before.interactions.count == 2 && before.folds?.count == 2)
        try await h.client.confirmRewind(.init(session: id, token: "rw-tok", files: .keep), epoch: 1, removed: ["t-2"])
        let visible = try #require(await h.client.sessionPresentationInputs(for: id).snapshot)
        #expect(visible.items == before.items.filter { $0.turn == "t-1" })
        #expect(visible.interactions == before.interactions.filter { $0.turn == "t-1" })
        #expect(visible.folds == before.folds?.filter { $0.turn == "t-1" })
        #expect(await h.client.sessionSnapshot(for: id) == before)
        await h.client.disconnect()
    }

    @Test(arguments: [ResetReason.rewound, .gap, .epochChanged])
    @MainActor func resyncRefreshesAllLoadedTurns(_ reason: ResetReason) async {
        let h = await DetailHarness.connected(subscribe: false)
        await h.server.showConversation(turns: 26)
        await h.detail.subscribe()
        await h.detail.loadOlderHistory()
        await h.server.showConversation(turns: 25, epoch: 2)
        await h.detail.handleEvent(.abpEvent(.resync(session: "sess-1", reason: reason, after: nil)))
        #expect(await h.server.subscriptions.map(\.tailTurns) == [20, 26])
        #expect(h.detail.turns.count == 25)
        await h.client.disconnect()
    }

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

    @Test @MainActor func aTurnThatWaitsForAnAnswerCanBeStopped() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        #expect(detail.pendingCard != nil && !detail.header.isWorking)
        #expect(detail.canInterrupt)
        await detail.interrupt()
        #expect(detail.isInterrupting)
        #expect(await harness.server.receivedMethods.filter { $0 == "session/interrupt" }.count == 1)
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

// Tests move it on one thread between steps only.
private final class DetailTestClock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}

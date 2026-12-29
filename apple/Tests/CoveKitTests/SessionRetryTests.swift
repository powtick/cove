import AgentBridgeKit
import Testing

@testable import CoveKit

@Suite("Prompt retry")
struct SessionRetryTests {
    @Test @MainActor func theSecondPromptWaitsForAcceptanceOfTheFirst() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        let arrival = await harness.server.holdNextPrompt()
        detail.draftText = "first"
        let first = Task { await detail.sendCurrentDraft() }
        for await _ in arrival { break }
        detail.draftText = "second"
        await detail.sendCurrentDraft()
        #expect(detail.draftText.isEmpty)
        #expect(detail.queuedInputs.last?.text == "second")
        let nextID = detail.queuedInputs.last?.id
        #expect(await harness.server.promptInputIDs.count == 1)
        await harness.server.releasePrompt()
        await first.value
        #expect(await harness.server.promptInputIDs.count == 2)
        #expect(await harness.server.promptInputIDs.last == nextID)
        #expect(detail.queuedInputs.isEmpty)
        await harness.client.disconnect()
    }

    @Test @MainActor func retrySendsOnlyTheFailedDecisionAndReusesItsKey() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        let card = try #require(detail.pendingCard)
        await harness.server.failNextAnswer()
        await detail.respond(to: card, with: .choice("always", allowPersist: true))
        #expect(detail.answerFailure?.reason == .hubNoReply)
        await detail.respond(to: card, with: .retry)
        await detail.respond(to: card, with: .retry)
        #expect(detail.answerFailure == nil)
        let answers = await harness.server.answers
        let first = try #require(answers.first)
        #expect(first.allowPersist == true)
        #expect(first.idempotencyKey != nil)
        #expect(answers == [first, first])
        await harness.client.disconnect()
    }

    @Test(arguments: [InputState.unknown, .failed])
    @MainActor func anAcceptedPromptNeverBecomesALocalResend(_ state: InputState) async throws {
        let at = Timestamp(rawValue: "2026-12-07T01:55:00.000Z")
        var input = PendingInput(
            id: "held", rev: 3, kind: .prompt, parts: [.text("draft")], state: state,
            createdAt: at, updatedAt: at)
        if state == .failed { input.retryable = true }
        let harness = await DetailHarness.connected(paused: input)
        let detail = harness.detail
        let bubble = try #require(detail.sendingMessages.first)
        #expect(detail.awaitingResend)
        #expect(detail.canResend(bubble))
        await detail.resumeQueue()
        #expect(await harness.server.retries.isEmpty)
        detail.draftText = "later"
        await detail.sendCurrentDraft()
        #expect(detail.queuedInputs.last?.text == "later")
        await detail.resendUnsent(id: bubble.id)
        #expect(
            await harness.server.retries == [
                InputResumeParams(session: detail.sessionID, retry: .init(inputID: input.id, expectedRev: 3))
            ])
        #expect(await harness.server.promptInputIDs.isEmpty)
        await harness.client.disconnect()
    }

    @Test @MainActor func staleRetryRefreshesFromTheHubAndNeverSubmitsTheNewRevision() async throws {
        let at = Timestamp(rawValue: "2026-12-07T01:55:00.000Z")
        var input = PendingInput(
            id: "changed", rev: 3, kind: .prompt, parts: [.text("draft")], state: .unknown, createdAt: at, updatedAt: at
        )
        let harness = await DetailHarness.connected(paused: input)
        let detail = harness.detail
        input.rev = 4
        await harness.server.pause(input)
        await detail.resendUnsent(id: input.id)
        #expect(await harness.server.retries.compactMap { $0.retry?.expectedRev } == [3])
        #expect(detail.sendingMessages.first?.retryRevision == 4)
        #expect(await harness.server.promptInputIDs.isEmpty)
        await harness.client.disconnect()
    }

    /// The agent takes a message out of its queue just as it is steered: the error goes once the message is seen to be
    /// on its way.
    @Test @MainActor func steeringAMessageTheAgentHasJustTakenIsNoFailure() async throws {
        let harness = await DetailHarness.connected(subscribe: false)
        let detail = harness.detail
        var snapshot = await harness.server.makeSampleSnapshot()
        snapshot.session.state.activity = .working
        snapshot.interactions = []
        let at = Timestamp(rawValue: "2026-12-07T01:56:00.000Z")
        var input = PendingInput(
            id: "queued", rev: 1, kind: .prompt, parts: [.text("one more thing")], state: .queued, position: 1,
            native: true, createdAt: at, updatedAt: at)
        snapshot.inputs = [input]
        await harness.server.setConversation(snapshot)
        await harness.server.takeQueue()
        await detail.subscribe()
        #expect(detail.queuedInputs.map(\.canSteer) == [true])
        await detail.steerQueuedInput(id: input.id)
        #expect(detail.failure?.action == .steer)

        input.state = .sending
        input.position = nil
        snapshot.inputs = [input]
        snapshot.cursor.seq += 1
        await harness.server.setConversation(snapshot)
        await detail.unsubscribe()
        await detail.subscribe()
        #expect(detail.queuedInputs.isEmpty)
        #expect(detail.sendingMessages.map(\.id) == [input.id])
        #expect(detail.failure == nil)
        await harness.client.disconnect()
    }

    @Test @MainActor func lateAcceptanceReleasesTheNextPromptWithoutResubmittingTheFirst() async throws {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        let accepted = SendingMessageProjection(id: "accepted", text: "fix tests")
        detail.markUnsent(
            accepted,
            retry: .sessionPrompt(
                .init(session: detail.sessionID, inputID: accepted.id, parts: [.text(accepted.text)], whenBusy: .queue)),
            failure: .init(action: .send, reason: .hubNoReply))
        detail.draftText = "later"
        await detail.sendCurrentDraft()
        let later = try #require(detail.queuedInputs.last)
        #expect(await harness.server.promptInputIDs.isEmpty)
        let arrival = await harness.server.holdNextPrompt()
        await detail.refreshFromClient()
        #expect(!detail.awaitingResend)
        for await _ in arrival { break }
        #expect(await harness.server.promptInputIDs == [later.id])
        await harness.server.releasePrompt()
        await harness.client.disconnect()
    }
}

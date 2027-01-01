import AgentBridgeKit
import Testing

@testable import CoveKit

@Suite("Explicit input refusals")
@MainActor
struct InputRetryTests {
    @Test(arguments: [true, false])
    func retriesOneInputAndDeliversItOnce(answer: Bool) async throws {
        let h = await DetailHarness.connected()
        let detail = h.detail
        let id = "q"
        var instant = ContinuousClock.now
        var waits: [Duration] = []
        detail.inputTime = InputRetryClock(
            now: { instant },
            sleep: { [weak detail] delay in
                waits.append(delay)
                if answer {
                    #expect(detail?.submittingAsyncItems.contains(id) == true)
                    #expect(detail?.asyncErrors[id] == nil)
                    #expect(detail?.asyncReplyDrafts[id] == "keep")
                } else {
                    #expect(detail?.isSending == true)
                    #expect(detail?.sendFailures == 0)
                }
                instant += delay
            })
        await h.server.refusePrompt("store_failed")
        await h.server.refusePrompt("store_failed")
        if answer {
            detail.asyncReplyDrafts[id] = "keep"
            #expect(await detail.sendAsyncReply(to: id, text: "keep"))
            #expect(detail.asyncReplyDrafts[id] == nil)
        } else {
            detail.draftText = "keep"
            await detail.sendCurrentDraft()
            #expect(detail.sendFailures == 0)
        }
        let ids = await h.server.promptInputIDs
        let first = try #require(ids.first)
        #expect(ids == [first, first, first])
        #expect(await h.server.deliveredPrompts == [first])
        #expect(waits == [.seconds(1), .seconds(2)])
        await h.client.disconnect()
    }

    @Test(arguments: [true, false])
    func expiresAfterFiveMinutesWithTheSameReason(answer: Bool) async throws {
        let h = await DetailHarness.connected()
        let detail = h.detail
        let start = ContinuousClock.now
        var instant = start
        detail.inputTime = InputRetryClock(now: { instant }, sleep: { delay in instant += delay })
        for _ in 0..<30 { await h.server.refusePrompt("store_failed") }
        let reason = "Cove is restoring this session. Try again later"
        if answer {
            detail.asyncQuestionDrafts["q"] = .init(answers: [.init(text: "keep")])
            #expect(await !detail.sendAsyncReply(to: "q", text: "keep"))
            #expect(detail.asyncQuestionDrafts["q"]?.answers.first?.text == "keep")
            #expect(detail.asyncErrors["q"] == reason)
            #expect(detail.submittingAsyncItems.isEmpty)
        } else {
            detail.draftText = "keep"
            await detail.sendCurrentDraft()
            #expect(detail.sendingMessages.last?.failure?.sentence == reason)
            #expect(detail.sendingMessages.last?.text == "keep")
            #expect(detail.sendFailures == 1)
        }
        #expect(start.duration(to: instant) == .seconds(300))
        #expect(await h.server.deliveredPrompts.isEmpty)
        #expect(await Set(h.server.promptInputIDs).count == 1)
        await h.client.disconnect()
    }

    @Test func noAutomaticResendAfterAnUncertainOrDefinitiveResult() async {
        let h = await DetailHarness.connected()
        let detail = h.detail
        detail.inputTime.sleep = { _ in Issue.record("Unexpected retry") }
        for name in ["timed_out", "connection_lost", "idempotency_mismatch", "forbidden"] {
            await h.server.refusePrompt(name, retryable: name != "forbidden")
            #expect(await !detail.sendAsyncReply(to: name, text: "keep"))
            if name != "forbidden" { #expect(detail.asyncErrors[name] == "unconfirmed") }
        }
        await h.server.refusePrompt("forbidden", retryable: false)
        detail.draftText = "keep"
        await detail.sendCurrentDraft()
        #expect(detail.sendFailures == 1)
        #expect(await h.server.promptInputIDs.count == 5)
        #expect(await h.server.deliveredPrompts.isEmpty)
        #expect(!SessionDetailModel.retryRefusedInput(CoveCallError.timedOut))
        #expect(!SessionDetailModel.retryRefusedInput(CoveCallError.disconnected))
        await h.client.disconnect()
    }

    @Test func otherDeviceAnswerStopsTheNextAttempt() async {
        let h = await DetailHarness.connected()
        let detail = h.detail
        detail.inputTime.sleep = { [weak detail] _ in detail?.reconcileAsyncReplies(["q": .answered]) }
        await h.server.refusePrompt("store_failed")
        _ = await detail.sendAsyncReply(to: "q", text: "keep")
        #expect(await h.server.promptInputIDs.count == 1)
        #expect(await h.server.deliveredPrompts.isEmpty)
        #expect(detail.asyncErrors["q"] == nil)
        await h.client.disconnect()
    }
}

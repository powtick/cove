import Testing

@testable import CoveKit

@Suite("Reply Markdown")
struct ReplyMarkdownTests {
    @Test func theReplyIsEveryReplyAsyncMessageAndPlanInOrderWithoutTheProcess() {
        let items: [TimelineItem] = [
            .userMessage(id: "u", text: "fix it", origin: .you(deviceName: nil), attachments: [], timestampISO: ""),
            .commentary(id: "c", text: "Looking at the tests.", isStreaming: false),
            .agentMessage(id: "a1", text: "First paragraph.\n\nSecond paragraph.", isStreaming: false),
            .agentMessage(id: "empty", text: "", isStreaming: false),
            .planDocument(id: "p", title: "Plan", markdown: "# Plan\n- step", revised: false),
            .asyncMessage(TimelineAsyncMessage(itemID: "m", text: "Done in the background."), isStreaming: false),
        ]
        let turn = TimelineTurn(id: "t", status: .completed, startedAtISO: "2026-12-19T00:00:00.000Z", items: items)
        #expect(
            turn.replyMarkdown
                == "First paragraph.\n\nSecond paragraph.\n\n# Plan\n- step\n\nDone in the background.")
        let process = TimelineTurn(
            id: "p", status: .completed, startedAtISO: "2026-12-19T00:00:00.000Z",
            items: [.commentary(id: "c", text: "Only process.", isStreaming: false)])
        #expect(process.replyMarkdown.isEmpty)
    }
}

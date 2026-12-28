import Foundation
import Testing

@testable import CoveKit

/// Where a conversation opens once a turn has finished (`design/components.md` §6).
@Suite("Final answer") struct FinalAnswerTests {
    private func reply(_ id: String, _ text: String = "Text") -> TimelineItem {
        .agentMessage(id: id, text: text, isStreaming: false)
    }

    private func answer(_ items: [TimelineItem], status: TimelineTurn.Status = .completed) -> String? {
        TimelineTurn(id: "t", status: status, startedAtISO: "", items: items).finalAnswerID
    }

    @Test func startsAtTheFirstOfTheLastReplies() {
        let step = TimelineItem.commentary(id: "c", text: "Looking", isStreaming: false)
        let plan = TimelineItem.planDocument(id: "p", title: "Plan", markdown: "# Plan", revised: false)
        #expect(answer([reply("a"), step, reply("b"), plan]) == "b")
        #expect(answer([reply("a"), reply("b"), step]) == "a")
        #expect(answer([step, reply("a"), reply("empty", "")]) == "a")
    }

    @Test func thereIsNoneWithoutAFinishedAnswer() {
        #expect(answer([]) == nil)
        #expect(answer([.commentary(id: "c", text: "Looking", isStreaming: false)]) == nil)
        #expect(answer([reply("a"), .error(id: "e", name: "api_error", message: "")]) == nil)
        for status in [TimelineTurn.Status.running, .interrupted, .failed] {
            #expect(answer([reply("a")], status: status) == nil)
        }
    }
}

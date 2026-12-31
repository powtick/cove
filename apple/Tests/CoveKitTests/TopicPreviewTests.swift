import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Topic card words and time")
struct TopicPreviewTests {
    private let topic = TopicEntry(id: .init(domainID: "one", topicID: "t"), name: "A", main: "main", open: 2)
    private let activity = "2026-12-24T04:05:00Z"

    private func entry(_ state: SessionDotState, turn: TurnPreview? = nil, id: String = "main") -> SessionListEntry {
        SessionListEntry(
            scopedID: .init(domainID: "one", sessionID: id), deviceID: "d", deviceName: "D", workspaceID: "w",
            repoName: "", branch: "", title: id, agent: "codex", topic: "t", dotState: state, openedAt: activity,
            lastActivityAt: activity, lastTurn: turn)
    }

    private func preview(_ main: SessionListEntry?, _ items: [InboxItem] = []) -> TopicPreview {
        TopicPreview(main: main, inbox: items) {
            $0 == ScopedSessionID(domainID: "one", sessionID: "writer") ? "Release notes" : nil
        }
    }

    @Test func inboxWordsWinOnlyForTheMainAndItsCurrentState() {
        func item(_ kind: InboxEntry.Kind, _ session: String = "main") -> InboxItem {
            InboxItem(
                domainID: "one",
                entry: InboxEntry(
                    id: "id", kind: kind, state: .open, version: 1, session: session, request: "r", occurrence: "",
                    interactionKind: kind == .pending ? "permission" : nil, waits: kind == .pending,
                    preview: kind == .pending ? "git status" : "Disconnected", title: "T",
                    at: .init(rawValue: activity), seen: false), session: nil, topics: ["t"])
        }
        let turn = TurnPreview(status: .completed, reply: "Done")
        let request = item(.pending)
        let error = item(.error)
        let waiting = preview(entry(.waiting, turn: turn), [error, request])
        #expect(waiting.text == request.text && waiting.ink == .waiting)
        let failed = preview(entry(.error, turn: turn), [request, error])
        #expect(failed.text == error.text && failed.ink == .error)
        #expect(preview(entry(.waiting, turn: turn), [item(.pending, "child")]).text == "Done")
        #expect(preview(entry(.none, turn: turn), [request, error]).text == "Done")
    }

    @Test func beforeAndAfterTheFirstReply() {
        var turn = TurnPreview(status: .running, prompt: "Check this")
        let first = preview(entry(.running, turn: turn))
        #expect(first.text == "You: Check this" && first.date == nil)
        turn.reply = "Checking"
        #expect(preview(entry(.running, turn: turn)).text == "Checking")
        turn.reply = "Started tests"
        #expect(preview(entry(.running, turn: turn)).text == "Started tests")
        #expect(preview(entry(.running)).text == "Running")
        #expect(preview(entry(.none)).text.isEmpty)
        #expect(preview(nil).text.isEmpty && preview(nil).date == nil)
    }

    @Test func mailNeverQuotesAnEnvelopeOrItsContents() {
        func mail(_ id: String) -> String {
            preview(
                entry(.running, turn: .init(status: .running, prompt: "<cove from=\"\(id)\" name=\"a\">payload</cove>"))
            ).text
        }
        #expect(mail("writer") == "Received a message from “Release notes”")
        #expect(mail("missing") == "Running")
    }

    #if canImport(Darwin)
        @Test func proseAcrossBlocks() {
            let markdown = """
                **One** [link](https://example.test)
                flows.

                | Key | Value |
                | --- | ----- |
                | a   | b     |

                ```swift
                let hidden = 1
                ```

                Next `word`.
                """
            let turn = TurnPreview(status: .completed, reply: markdown)
            #expect(preview(entry(.none, turn: turn)).text == "One link flows. Next word.")
            let code = TurnPreview(status: .running, prompt: "*Check* this", reply: "```\ncode")
            #expect(preview(entry(.running, turn: code)).text == "You: Check this")
        }
    #endif

    @Test func anotherRunningSessionLeavesTheTimeAlone() {
        let turn = TurnPreview(status: .completed, endedAt: "2026-12-23T09:00:00Z", reply: "Done")
        let main = entry(.none, turn: turn)
        let state = TopicRules.state(of: topic, in: [main, entry(.running, id: "child")])
        #expect(state.lead == .running)
        #expect(preview(main).date == TimeFormatter.parseISO8601("2026-12-23T09:00:00Z"))
        #expect(preview(entry(.none)).date == TimeFormatter.parseISO8601(activity))
        #expect(preview(entry(.running, turn: turn)).date == nil)
    }
}

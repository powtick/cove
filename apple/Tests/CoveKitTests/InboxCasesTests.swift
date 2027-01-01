import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// The inbox page against the cases both clients share (`design/usecases/inbox.json`), and what an entry says.
@Suite("Inbox rules")
struct InboxCasesTests {
    private struct Fixture: Decodable {
        struct Case: Decodable {
            let id: String
            let input: Input
            let expected: Expected
        }
        struct Input: Decodable {
            struct Session: Decodable {
                let id: String
                var topic: String?
                var task: String?
            }
            struct At: Decodable {
                let tab: String
                var type: String?
                var scope: String?
            }
            struct Move: Decodable {
                let entry: Entry
                let to: String
                var back: Bool?
            }
            let topics: [String]
            let sessions: [Session]
            let entries: [Entry]
            let at: At
            let moves: [String: Move]
        }
        struct Entry: Decodable {
            let id: String
            let domain: String
            let kind: String
            let state: String
            let version: Int
            var session: String?
            var task: String?
            let at: String
        }
        struct Expected: Decodable, Equatable {
            struct Mark: Decodable, Equatable {
                let todo: Int
                let unread: Bool
            }
            let groups: JSONValue
            let topics: JSONValue
            let tabs: [String: Int]
            let types: [String: Int]
            let elsewhere: Int
            let mark: Mark
        }
        struct Question: Decodable {
            let id: String
            let enabled, live, dismissed, show: Bool
            let state: String?
        }
        let questions: [Question]
        let cases: [Case]
    }

    private static func fixture() throws -> Fixture {
        let root = (0..<4).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("design/usecases/inbox.json"))
        return try JSONDecoder().decode(Fixture.self, from: data)
    }

    @Test func questions() throws {
        for q in try Self.fixture().questions {
            let state: InboxItem.Place? = q.state.map { $0 == "open" ? .open : .later }
            #expect(
                InboxRules.showQuestion(enabled: q.enabled, live: q.live, state: state, dismissed: q.dismissed)
                    == q.show, "\(q.id)")
        }
    }

    private static let tabs: [String: InboxItem.Tab] = ["todo": .todo, "unread": .unread, "later": .later]
    private static let sources: [(String, InboxItem.Source)] = [
        ("sessions", .sessions), ("topics", .topics), ("tasks", .automations), ("plugins", .plugins),
    ]
    private static let targets: [String: InboxMove.Target] = ["done": .done, "open": .open, "later": .later]

    private func item(_ entry: Fixture.Entry, _ input: Fixture.Input) -> InboxItem {
        let known = input.sessions.first { $0.id == entry.session }
        return InboxItem(
            domainID: entry.domain,
            entry: InboxEntry(
                id: entry.id, kind: .init(rawValue: entry.kind), state: .init(rawValue: entry.state),
                version: entry.version, session: entry.session, task: entry.task, request: entry.id, occurrence: "",
                waits: false, title: entry.id, at: .init(rawValue: entry.at), seen: false),
            session: known.map { .init(topic: $0.topic, automated: $0.task != nil) }, topics: Set(input.topics))
    }

    @Test func thePageIsTheOneTheDesktopShows() throws {
        for test in try Self.fixture().cases {
            let input = test.input
            let items = input.entries.map { item($0, input) }
            var moves: InboxRules.Moves = [:]
            for move in input.moves.values {
                let moved = item(move.entry, input)
                let target = try #require(Self.targets[move.to])
                moves[moved.id] = InboxMove(item: moved, to: target, back: move.back == true)
            }
            let page = InboxRules.page(
                items, tab: try #require(Self.tabs[input.at.tab]),
                source: Self.sources.first { $0.0 == input.at.type }?.1, scope: input.at.scope, moves: moves)
            let name = { (source: InboxItem.Source) in Self.sources.first { $0.1 == source }?.0 ?? "" }
            let mark = InboxRules.mark(items, moves)
            let shown = Fixture.Expected(
                groups: .array(
                    page.groups.map { group in
                        .array([
                            .string(name(group.source)),
                            .array(group.rows.map { .array([.string($0.id.entryID), .bool($0.moved)]) }),
                        ])
                    }),
                topics: .array(
                    page.groups.flatMap(\.topics).map { topic in
                        .array([
                            .string(topic.id.topicID), .array(topic.rows.map { .string($0.id.entryID) }),
                            .number(Double(topic.count)),
                        ])
                    }),
                tabs: Self.tabs.mapValues { page.tabs[$0] ?? 0 },
                types: Dictionary(uniqueKeysWithValues: Self.sources.map { ($0.0, page.sources[$0.1] ?? 0) }),
                elsewhere: page.elsewhere, mark: .init(todo: mark.todo, unread: mark.unread))
            #expect(shown == test.expected, "\(test.id)")
        }
    }

    private func said(
        _ kind: InboxEntry.Kind, card: String? = nil, preview: String? = nil, task: String? = nil,
        reason: String? = nil,
        request: String = "r"
    ) -> String {
        InboxItem(
            domainID: "d",
            entry: InboxEntry(
                id: "e", kind: kind, state: .open, version: 1, task: task, request: request, occurrence: "",
                interactionKind: card, waits: false, reason: reason, preview: preview, title: "t",
                at: "2026-12-07T01:00:00.000Z", seen: false),
            session: nil, topics: []
        ).text
    }

    @Test func anEntrySaysWhatIsAskedOrWhatWentWrong() {
        #expect(said(.pending, card: "permission", preview: "git push").hasSuffix("git push"))
        #expect(said(.pending, card: "question", preview: "Which one?") == "Which one?")
        #expect(said(.pending, card: "plan_approval", preview: "Paging") != "Paging")
        #expect(said(.done, preview: "All green.") == "All green.")
        #expect(said(.error, preview: "Rate limited") == "Rate limited")
        #expect(said(.error, task: "job", reason: "host_unreachable") == AutomationText.reason("host_unreachable"))
        let failed = said(.error)
        #expect(said(.error, preview: "the agent exited") != "the agent exited")
        #expect(said(.error, request: "input:" + String(repeating: "a", count: 64)) != failed)
    }

    @Test func aTimeOfTodayIsOnlyTheTime() throws {
        let zone = try #require(TimeZone(identifier: "UTC"))
        let now = try #require(TimeFormatter.parseISO8601("2026-12-07T10:00:00.000Z"))
        let date = try #require(TimeFormatter.parseISO8601("2026-12-07T09:05:00.000Z"))
        #expect(AutomationText.past(date, now: now, in: zone) == "09:05")
        let before = date.addingTimeInterval(-86_400)
        #expect(AutomationText.past(before, now: now, in: zone) == AutomationText.near(before, now: now, in: zone))
    }
}

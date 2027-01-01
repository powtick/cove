import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// The session list's rows and the topics' trees against the cases both clients share (`design/usecases/`).
@Suite("Shared cases of the session list and topics")
struct TopicCasesTests {
    private struct Fixture<Input: Decodable, Expected: Decodable>: Decodable {
        struct Case: Decodable {
            let id: String
            let input: Input
            let expected: Expected
        }
        let cases: [Case]
    }

    private struct SessionInput: Decodable {
        let id: String
        var device: String?
        var repo: String?
        var branch: String?
        var topic: String?
        var by: String?
        let openedAt: String
        var closedAt: String?
        var attention: String?
        var titleSource: TitleSource?

        var entry: SessionListEntry {
            let state: SessionDotState =
                switch attention {
                case "needs_you": .waiting
                case "error": .error
                case "done": .unread
                case "working": .running
                default: .none
                }
            return SessionListEntry(
                scopedID: ScopedSessionID(domainID: "home", sessionID: id), deviceID: device ?? "mac",
                deviceName: device ?? "mac", workspaceID: repo ?? "harbor", worktreeID: branch ?? "main",
                repoName: repo ?? "harbor", branch: branch ?? "main", title: id, titleSource: titleSource,
                agent: "claude", sender: by,
                topic: topic, dotState: closedAt == nil ? state : .none, openedAt: openedAt, archivedAt: closedAt,
                lastActivityAt: openedAt)
        }
    }

    private func load<Input: Decodable, Expected: Decodable>(
        _ name: String, _: Input.Type, _: Expected.Type
    ) throws -> [Fixture<Input, Expected>.Case] {
        try decode(name, as: Fixture<Input, Expected>.self).cases
    }

    private func decode<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
        let root = (0..<4).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("design/usecases/\(name)"))
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: data)
    }

    private struct TopicOrderInput: Decodable {
        struct Item: Decodable {
            let domain, id, createdAt: String
            let ended: Bool?
        }
        let topics: [Item]
        let saved: [String]
        let domain: String?
        let from, to: Int
    }

    private struct TopicOrderResult: Decodable {
        let live, saved: [String]
    }

    @Test func topicOrder() throws {
        for test in try load("topic-order.json", TopicOrderInput.self, TopicOrderResult.self) {
            let input = test.input
            let topics = input.topics.map {
                TopicEntry(
                    id: .init(domainID: $0.domain, topicID: $0.id), name: $0.id, main: $0.id,
                    createdAt: $0.createdAt, open: $0.ended == true ? 0 : 1)
            }
            let layout = NavigationLayout(pins: ["repo"], orders: ["topics": input.saved, "devices": ["mac"]])
            let list = TopicList(topics, layout: layout, domain: input.domain)
            #expect(list.live.map(\.id.storageKey) == test.expected.live, "\(test.id)")
            let place = list.place(at: input.from)
            let moved = try #require(layout.moving(place, to: input.to))
            #expect(moved.orders["topics"] == test.expected.saved, "\(test.id)")
            #expect(moved.orders["devices"] == ["mac"] && moved.pins == ["repo"])
            #expect(layout.moving(place, to: input.from) == nil)
            let reopened = TopicList(topics, layout: .parse(moved.data), domain: input.domain)
            #expect(reopened.live.map(\.id.storageKey) == test.expected.saved.filter(test.expected.live.contains))
            #expect(reopened.ended == list.ended)
        }
    }

    private struct SessionList: Decodable {
        struct Home: Decodable {
            struct Case: Decodable {
                enum State: String, Decodable, CaseIterable { case active, search, dissolved }
                let state: State
                let atHome, inTopics, inFilter: Bool
            }
            let session, device, topic, home, name: String
            let cases: [Case]
        }
        let topicHomes: Home
    }

    @Test func topicHomesFollowTheSharedSessionListCases() throws {
        let home = try decode("session-list.json", as: SessionList.self).topicHomes
        #expect(Set(home.cases.map(\.state)) == Set(SessionList.Home.Case.State.allCases))
        let topic = TopicEntry(id: .init(domainID: "home", topicID: home.topic), name: home.name, main: home.session)
        for test in home.cases {
            let dissolved = test.state == .dissolved
            let source = NavigationSource(
                id: "home", name: "Home",
                devices: [.init(id: home.device, name: home.device, hardware: .desktop, online: true)],
                projects: [], topics: dissolved ? [] : [topic])
            let session = SessionListEntry(
                scopedID: topic.main, deviceID: home.device, deviceName: home.device, workspaceID: home.home,
                isTopicHome: true, repoName: home.name, branch: "", title: home.session, agent: "claude",
                topic: dissolved ? nil : home.topic, dotState: .none, openedAt: "", lastActivityAt: "")
            let nav = SessionNavigation.build(
                sources: [source], tree: SessionTreeBuilder.build(sessions: [session]), layout: .init(),
                query: test.state == .search ? home.session : "")
            let repos = nav.devices.flatMap(\.repos)
            #expect(repos.flatMap(\.sessions).contains(session) == test.atHome)
            #expect(nav.topics.contains { $0.place.entry == session } == test.inTopics)
            #expect(nav.choices.contains { $0.id == session.repositoryID } == test.inFilter)
            #expect(repos.map(\.group.repoName) == (test.atHome ? [home.name] : []))
        }
    }

    // MARK: session-rows.json

    private struct RowsInput: Decodable {
        let sessions: [SessionInput]
        var topics: [String]?
        var expanded: [String: Bool]?
        var only: String?
        var open: String?

        var entries: [SessionListEntry] { sessions.map(\.entry) }

        /// One device `mac` in domain `home`, and `box`; every repository's primary checkout is on `main`.
        var source: NavigationSource {
            let devices = ["mac", "box"].filter { id in entries.contains { $0.deviceID == id } }
            var projects: [NavigationSource.ProjectInfo] = []
            for entry in entries {
                guard !projects.contains(where: { $0.header.id == entry.repositoryID }) else { continue }
                projects.append(
                    .init(
                        header: RepositoryGroup(
                            id: entry.repositoryID, domainID: "home", deviceID: entry.deviceID,
                            deviceName: entry.deviceName, workspaceID: entry.workspaceID, repoName: entry.repoName,
                            branches: []),
                        primaryWorktreeID: "main", primaryBranch: "main", path: "", worktreePaths: [:]))
            }
            return NavigationSource(
                id: "home", name: "Home",
                devices: devices.map { .init(id: $0, name: $0, hardware: .desktop, online: true) },
                projects: projects,
                topics: (topics ?? []).map {
                    TopicEntry(id: ScopedTopicID(domainID: "home", topicID: $0), name: $0, main: "")
                })
        }

        func navigation(_ layout: NavigationLayout = .init()) -> SessionNavigation {
            let source = self.source
            let tree = SessionTreeBuilder.build(sessions: entries).ordered(by: source.projects.map(\.header))
            return SessionNavigation.build(
                sources: [source], tree: tree, layout: layout,
                only: only.map { "home::" + $0.replacingOccurrences(of: "/", with: "::") })
        }
    }

    /// A key as the cases write it: the domain left out, `/` between its parts.
    private func short(_ key: String) -> String {
        key.replacingOccurrences(of: "home::", with: "").replacingOccurrences(of: "::", with: "/")
    }

    private func written(_ row: NavigationRow) -> String {
        var parts = [short(row.id)]
        let lead: SessionListEntry?
        switch row {
        case .session(let item):
            parts = [String(repeating: "  ", count: item.depth) + short(row.id)]
            if item.kids > 0 { parts.append("(\(item.kids))") }
            if item.expanded { parts.append("⌄") }
            lead = item.lead
        case .topics(let count, let expanded, let call):
            parts.append("(\(count))")
            if expanded { parts.append("⌄") }
            lead = call
        case .more(_, let count, let shown, _):
            parts.append("(\(count))")
            lead = shown
        case .device(_, _, let shown), .repo(_, _, let shown, _), .branch(_, _, _, let shown, _), .pins(_, let shown):
            lead = shown
        case .archive, .archived:
            lead = nil
        }
        if let lead { parts.append("!\(lead.scopedID.sessionID)") }
        return parts.joined(separator: " ")
    }

    @Test func theListsRows() throws {
        let cases = try load("session-rows.json", RowsInput.self, [String].self)
        #expect(cases.count > 8)
        for test in cases {
            let folds = NavigationFolds(
                expanded: Dictionary(
                    uniqueKeysWithValues: (test.input.expanded ?? [:]).map { key, open in
                        (key.replacingOccurrences(of: "s:", with: "s:home::"), open)
                    }),
                open: test.input.open.map { ScopedSessionID(domainID: "home", sessionID: $0) })
            let rows = NavigationRow.rows(test.input.navigation(), folds)
            #expect(rows.map(written) == test.expected, "\(test.id)")
        }
    }

    private func rowsInput(_ id: String) throws -> RowsInput {
        try #require(try load("session-rows.json", RowsInput.self, [String].self).first { $0.id == id }).input
    }

    @Test func openingASessionUnfoldsTheOnesThatSentItOutOrTheOnesInTopics() throws {
        let id = { ScopedSessionID(domainID: "home", sessionID: $0) }
        let sent = try rowsInput("sent-out-unfolded").navigation()
        #expect(
            sent.rowsAbove(id("grandkid"))?.map(short) == [
                "s:kid", "s:lead", "b:mac/harbor/main", "g:mac/harbor", "n:mac",
            ])
        #expect(try rowsInput("in-topics-unfolded").navigation().rowsAbove(id("t2")) == ["topics"])
    }

    @Test func theRepositoriesToChooseFromSayWhatWaitsInThemInATopicOrNot() throws {
        let nav = try rowsInput("in-topics-at-the-end").navigation(NavigationLayout(pins: ["home::mac::lantern"]))
        #expect(nav.choices.map { short($0.id) } == ["mac/harbor", "mac/lantern"])
        #expect(nav.choices.map { $0.call?.scopedID.sessionID } == ["u1", nil])
    }

    @Test func aSentOutSessionSaysWhereElseItWorksAndStaysPut() throws {
        func item(_ id: String, device: String = "mac", repo: String = "harbor", branch: String = "main") throws
            -> SessionRowItem
        {
            let lead =
                #"{"id":"lead","device":"mac","repo":"harbor","branch":"main","opened_at":"2026-12-07T01:00:00Z"}"#
            let kid =
                #"{"id":"\#(id)","by":"lead","device":"\#(device)","repo":"\#(repo)","branch":"\#(branch)","opened_at":"2026-12-07T02:00:00Z"}"#
            let decoder = JSONDecoder()
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            let input = try decoder.decode(RowsInput.self, from: Data(#"{"sessions":[\#(lead),\#(kid)]}"#.utf8))
            let nav = input.navigation()
            let rows = NavigationRow.rows(nav, .init(expanded: ["s:home::lead": true]))
            let row = try #require(rows.first { $0.id == "s:home::\(id)" })
            #expect(row.place(in: nav, layout: .init(), rows: rows) == nil, "not reordered: it stays under its sender")
            guard case .session(let item) = row else { throw CancellationError() }
            return item
        }
        #expect(try item("same").note.isEmpty)
        #expect(try item("branch", branch: "feat/x").note == "feat/x")
        #expect(try item("repo", repo: "tide").note == "tide")
        #expect(try item("device", device: "box", repo: "tide").note == "tide · box")
    }

    // MARK: topics.json

    private struct TopicInput: Decodable {
        let main: String
        let current: String?
        let sessions: [SessionInput]
    }

    private struct TreeRow: Decodable, Equatable {
        let id: String
        let depth: Int
        let open: Bool

        init(_ id: String, _ depth: Int, _ open: Bool) { (self.id, self.depth, self.open) = (id, depth, open) }

        init(from decoder: any Decoder) throws {
            var row = try decoder.unkeyedContainer()
            self.init(try row.decode(String.self), try row.decode(Int.self), try row.decode(Bool.self))
        }
    }

    private struct TopicExpected: Decodable {
        struct Display: Decodable {
            let mainLabel, selected, quiet, showPlace: Bool
        }

        let tree: [TreeRow]
        let display: [String: Display]?
        let closed: [String]
        let lead: String?
        let waiting: Int
    }

    @Test func aTopicsTreeItsClosedOnesAndItsMark() throws {
        let cases = try load("topics.json", TopicInput.self, TopicExpected.self)
        #expect(!cases.isEmpty)
        for test in cases {
            let topic = TopicEntry(
                id: ScopedTopicID(domainID: "home", topicID: "t"), name: "t", main: test.input.main)
            let sessions = test.input.sessions.map(\.entry)
            let found = TopicRules.tree(of: topic, in: sessions)
            func rows(_ nodes: [TopicNode], _ depth: Int) -> [TreeRow] {
                nodes.flatMap { [TreeRow($0.entry.scopedID.sessionID, depth, $0.open)] + rows($0.kids, depth + 1) }
            }
            #expect(rows(found.tree, 0) == test.expected.tree, "\(test.id)")
            if let display = test.expected.display {
                let origin = ScopedSessionID(domainID: "home", sessionID: try #require(test.input.current))
                func checkDisplay(_ node: TopicNode) throws {
                    let id = node.id.sessionID
                    let expected = try #require(display[id])
                    #expect(node.usesMainLabel == expected.mainLabel, "\(test.id) \(id)")
                    #expect(node.isSelected(from: origin) == expected.selected, "\(test.id) \(id)")
                    #expect(node.isQuiet == expected.quiet, "\(test.id) \(id)")
                    #expect(node.open == expected.showPlace, "\(test.id) \(id)")
                    try node.kids.forEach(checkDisplay)
                }
                try found.tree.forEach(checkDisplay)
            }
            #expect(found.closed.map(\.scopedID.sessionID) == test.expected.closed, "\(test.id)")
            let state = TopicRules.state(of: topic, in: sessions)
            let lead: SessionDotState =
                switch test.expected.lead {
                case "needs_you": .waiting
                case "error": .error
                case "done": .unread
                case "working": .running
                default: .none
                }
            #expect(state.lead == lead && state.waiting == test.expected.waiting, "\(test.id)")
        }
    }

    @Test func mainRowUsesOnlyUserTitlesFromTheSessionSummary() throws {
        var session = try #require(MockHubFixture.loadDefault().sessions.first)
        session.summary.title = "Export plan"
        for source: TitleSource? in [.user, .agent, .auto, nil] {
            session.summary.titleSource = source
            let entry = SessionListEntry(
                domainID: "home", session: session, deviceName: "Mac", domainReachable: true, deviceOnline: true)
            let main = TopicNode(entry: entry, open: true, main: true, kids: [])
            #expect(main.usesMainLabel == (source != .user))
            #expect(entry.displayTitle == "Export plan")
        }
    }

    @Test func whatATopicTakesAlongAndWhatItCanBeMadeOf() {
        func entry(_ id: String, by: String? = nil, topic: String? = nil, replaced: String? = nil, closed: Bool = false)
            -> SessionListEntry
        {
            SessionListEntry(
                scopedID: ScopedSessionID(domainID: "home", sessionID: id), deviceID: "mac", deviceName: "mac",
                workspaceID: "harbor", repoName: "harbor", branch: "main", title: id, agent: "claude", sender: by,
                topic: topic, replacedBy: replaced, dotState: .none, openedAt: "2026-12-07T01:00:00.000Z",
                archivedAt: closed ? "2026-12-07T02:00:00.000Z" : nil, lastActivityAt: "2026-12-07T01:00:00.000Z")
        }
        let sessions = [
            entry("main"), entry("kid", by: "main", closed: true), entry("grandkid", by: "kid"),
            entry("former", replaced: "main", closed: true), entry("ofFormer", by: "former"),
            entry("other", by: "main", topic: "u"), entry("ofOther", by: "other", topic: "u"), entry("alone"),
        ]
        let taken = TopicRules.takenAlong(by: sessions[0].scopedID, in: sessions)
        #expect(Set(taken.map(\.sessionID)) == ["main", "kid", "grandkid", "former", "ofFormer"])
        let known: Set = [ScopedTopicID(domainID: "home", topicID: "u")]
        let offered = TopicRules.candidates(in: sessions, topics: known, limit: 5)
        #expect(offered.map(\.entry.scopedID.sessionID) == ["main"] && offered.map(\.sent) == [2])
        // A topic that is not there any more keeps nobody.
        #expect(TopicRules.candidates(in: sessions, topics: [], limit: 5).count == 2)
    }
}

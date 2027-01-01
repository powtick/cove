#if DEBUG
    import CoveKit
    import Foundation
    import SwiftUI

    /// Offline sample data for `CoveUITests`, loaded only in Debug builds when launched with `-cove-ui-fixture`.
    @MainActor
    enum DebugFixture {
        static let launchFlag = "-cove-ui-fixture"
        /// Each time the app comes to the front, as if a notification of Lab's automation had been tapped.
        static let notifiedFlag = "-cove-ui-notified"
        /// The same of a session of Workshop's topic that another one sent out.
        static let notifiedSessionFlag = "-cove-ui-notified-session"
        /// With topics: without it the domains' hubs are older ones that have none.
        static let topicsFlag = "-cove-ui-topics"
        static var hasTopics: Bool { ProcessInfo.processInfo.arguments.contains(topicsFlag) }
        /// With topics, and no conversation that is in none.
        static let allInTopicsFlag = "-cove-ui-all-in-topics"
        /// With topics and an inbox, which keeps the marks itself: there is no hub.
        static let inboxFlag = "-cove-ui-inbox"
        static var hasInbox: Bool { ProcessInfo.processInfo.arguments.contains(inboxFlag) }

        private struct Fixture: Decodable {
            let sessions: [CoveSession]
            let devices: [Device]
            let workspaces: [CoveWorkspace]
            let hello: HelloResult
            let tasks: [CoveTask]
            let plugins: [Plugin]
            let pluginLibraries: [PluginLibrary]

            private enum CodingKeys: String, CodingKey {
                case sessions, devices, workspaces, hello, tasks, plugins
                case pluginLibraries = "plugin_libraries"
            }
        }

        /// Workshop's topics: one that goes on, with a session sent out by one that was sent out, and one that ended.
        private static let exportPath = "/home/dev/.cove/topics/export"
        private static let exportHome = CoveWorkspace(
            id: id("130"), device: id("020"), homeTopic: "export",
            kind: .git, name: "export", path: exportPath, worktrees: [])

        private static var topics: [SessionTopic] {
            [
                SessionTopic(
                    id: "export", name: "Billing export", repo: "harbor",
                    home: .init(
                        device: id("020"), deviceName: "Mac mini", ready: true,
                        workspace: exportHome.id, path: exportPath, files: "files-export"),
                    repos: [
                        .init(
                            device: id("020"), workspace: id("100"), note: "Billing service", deviceName: "Mac mini",
                            path: "/home/dev/code/harbor", name: "harbor", removed: false),
                        .init(
                            device: id("021"), workspace: id("110"), deviceName: "MacBook Pro",
                            path: "/home/dev/code/lantern", name: "lantern", removed: false),
                        .init(
                            device: id("022"), workspace: "retired", deviceName: "build-01",
                            path: "/srv/dev/old", name: "old", removed: true),
                    ], mainSession: id("204"), open: 4, waiting: 2, closed: 1,
                    version: 1, createdAt: "2026-12-07T01:00:00.000Z", updatedAt: "2026-12-07T01:00:00.000Z"),
                SessionTopic(
                    id: "theme", name: "Dark theme", repo: "lantern",
                    home: .init(device: id("021"), deviceName: "MacBook Pro", ready: false), repos: [],
                    mainSession: id("292"), open: 0, waiting: 0, closed: 1, version: 1,
                    createdAt: "2026-12-05T01:00:00.000Z", updatedAt: "2026-12-05T01:00:00.000Z"),
            ]
        }

        /// Enough live rows for an edge scroll, isolated from the ordinary fixture's session counts.
        private static func addCards(to topics: inout [SessionTopic], sessions: inout [CoveSession]) {
            let names = [
                "Homelab", "Preview environment", "Search", "Notifications", "Release checklist", "Onboarding",
                "Agent settings", "Terminal", "Inbox", "Build pipeline", "File browser", "Typography", "Deployment",
                "Keyboard shortcuts", "Sync", "Backups",
            ]
            guard let main = sessions.first(where: { $0.summary.id == id("204") }) else { return }
            for (index, name) in names.enumerated() {
                var session = main
                let key = "card-\(index)"
                session.summary.id = id(String(300 + index))
                session.topic = key
                session.homeTopic = nil
                session.homeName = nil
                sessions.append(session)
                let date = "2026-11-\(30 - index)T01:00:00.000Z"
                topics.append(
                    SessionTopic(
                        id: key, name: name, mainSession: session.summary.id, open: 1, waiting: 0, closed: 0,
                        version: 1, createdAt: .init(rawValue: date), updatedAt: .init(rawValue: date)))
            }
        }

        /// CJK fixture with mixed lengths, no preview and all five live states.
        private static func previews(
            _ cards: inout [SessionTopic], _ sessions: inout [CoveSession], _ items: inout [InboxEntry]
        ) {
            // design-lint: allow H14 CJK topic fixture data
            let names = ["工作台优化与修复", "插件", "主对话提示", "后台任务被打断后重新连接的提示与恢复方式", "Homelab", "设置"]
            let words = [
                // design-lint: allow H14 CJK topic fixture data
                "正在检查会话页的键盘和返回按钮。整理完录屏再对照输入框的位置。",
                // design-lint: allow H14 CJK topic fixture data
                "git merge feat/plugin-polish", "两个分支都合进了临时分支，更新记录也补上了。正在跑最后一轮检查。",
                // design-lint: allow H14 CJK topic fixture data
                "连接中断", "浏览器测试通过。", "",
            ]
            for index in names.indices {
                let key = "card-\(index)"
                guard let card = cards.firstIndex(where: { $0.id == key }),
                    let row = sessions.firstIndex(where: { $0.topic == key })
                else { continue }
                cards[card].name = names[index]
                var session = sessions[row]
                let stamp = Date(timeIntervalSinceNow: Double(-600 * (index + 1)))
                session.summary.lastActivityAt = .init(stamp)
                session.summary.lastTurn = .init(
                    status: index == 0 ? .running : .completed, endedAt: index == 0 ? nil : .init(stamp),
                    reply: words[index])
                if index == 0 { session.summary.state.activity = .working }
                if index == 1 { session.summary.pendingInteractions = 1 }
                if index == 3 { session.summary.state.error = .init(name: "interrupted", message: words[index]) }
                if index > 3 { session.seenAt = .init(stamp) }
                if index == 1 || index == 3 {
                    items.append(
                        InboxEntry(
                            id: key, kind: index == 1 ? .pending : .error, state: .open, version: 1,
                            session: session.summary.id, request: key, occurrence: "",
                            interactionKind: index == 1 ? "permission" : nil, waits: index == 1,
                            preview: words[index], title: names[index], at: .init(stamp), seen: false))
                }
                sessions[row] = session
            }
            cards.removeAll { $0.id == "export" }
        }

        static let sentOutTwice = id("201")

        /// What waits in Workshop, and one thing in Lab.
        static var approvalConversation: [TimelineTurn] {
            let start = "2026-12-30T10:00:00Z"
            return [
                TimelineTurn(
                    id: "review", status: .completed, startedAtISO: start, endedAtISO: "2026-12-30T10:01:00Z",
                    items: [
                        .userMessage(
                            id: "plan", text: "The export is ready. Can you find a time to review it with Lee?",
                            origin: .you(deviceName: nil), attachments: [], timestampISO: start),
                        .agentMessage(
                            id: "invite",
                            text:
                                "You are both free on Friday at 14:00 or 16:30. I prepared an invitation for you to review.",
                            isStreaming: false),
                    ], hasUserMessage: true, startsWithPrompt: true)
            ]
        }

        static var demoCards: [String: PluginApprovalResult] {
            guard let url = Bundle.main.url(forResource: "approval.en", withExtension: "json"),
                let data = try? Data(contentsOf: url),
                let cards = try? JSONDecoder().decode([String: PluginApprovalResult].self, from: data)
            else { return [:] }
            return cards
        }
        private static func inbox(_ domain: Int) -> [InboxEntry] {
            func entry(
                _ name: String, _ kind: InboxEntry.Kind, _ session: String?, _ preview: String?, minute: Int,
                card: String? = nil, later: Bool = false, task: String? = nil, seen: Bool = false
            ) -> InboxEntry {
                InboxEntry(
                    id: name, kind: kind, state: later ? .later : .open, version: 1, session: session.map(id),
                    task: task, request: name, occurrence: "", plugin: card == "plugin" ? "mail" : nil,
                    pluginAccount: card == "plugin" ? demoCards[name]?.account : nil,
                    pluginName: card == "plugin" ? demoCards[name]?.plugin : nil,
                    pluginIcon: card == "plugin" && name != "choice" ? (name == "fallback" ? "memory" : "mail") : nil,
                    interactionKind: card,
                    waits: card != nil && name != "asked", reason: task == nil ? nil : "host_unreachable",
                    preview: preview, title: task == nil ? "Session" : "Nightly tests", agent: "claude-code",
                    at: .init(Date(timeIntervalSinceNow: Double(-60 * minute))), seen: seen)
            }
            if eventDemo {
                guard domain == 0 else { return [] }
                return [
                    entry("ask", .pending, "203", "Review the export?", minute: 2, card: "question"),
                    entry("nightly-failed", .error, nil, nil, minute: 60, task: "nightly"),
                ]
            }
            guard domain == 0 else {
                return [entry("lab", .pending, "203", "Keep the old name?", minute: 3, card: "question")]
            }
            if ProcessInfo.processInfo.arguments.contains("-cove-ui-approval") {
                return ["trash", "send", "reply", "choice", "fallback", "unknown"].enumerated().compactMap { i, key in
                    guard let card = demoCards[key] else { return nil }
                    return entry(
                        key, .pending, "203", key == "unknown" ? "Future message" : card.title, minute: i + 1,
                        card: "plugin")
                } + [
                    entry("nightly-failed", .error, nil, nil, minute: 60, task: "nightly"),
                    entry("review", .done, "206", "The review is ready.", minute: 9),
                    entry("read", .done, "203", "The toolchain is upgraded.", minute: 40),
                    entry("nightly-report", .done, "203", "All tests passed.", minute: 45, task: "nightly"),
                ]
            }
            return [
                entry("push", .pending, "203", "git push -u origin fix/retry-backoff", minute: 5, card: "permission"),
                entry(
                    "asked", .pending, "206", "Accept the old signature for another month?", minute: 18,
                    card: "question"),
                entry("plan", .pending, "205", "Plugin interface v0", minute: 8, card: "plan_approval"),
                entry("failed", .error, "201", "14 tests failed: the database can't be reached", minute: 12),
                entry("launch", .error, nil, nil, minute: 90, task: "nightly"),
                entry(
                    "ended", .done, "206", "Paging uses a cursor now, and ten thousand rows export in one go.",
                    minute: 9),
                entry("read", .done, "203", "The toolchain is upgraded.", minute: 40),
                entry("main", .done, "204", "The interface is settled.", minute: 16),
                entry("put-off", .done, "206", "Chapter two is written.", minute: 2_000, later: true, seen: true),
            ]
        }

        private static func id(_ last: String) -> String { "0190a8f0-0000-7000-8000-000000000\(last)" }

        private static func inTopics(_ sessions: [CoveSession]) -> [CoveSession] {
            let inside: [String: (topic: String, by: String?)] = [
                id("204"): ("export", nil), id("205"): ("export", id("204")), id("201"): ("export", id("205")),
                id("208"): ("export", id("204")), id("291"): ("export", id("204")), id("292"): ("theme", nil),
            ]
            return sessions.map { session in
                var session = session
                if let place = inside[session.summary.id] {
                    session.topic = place.topic
                    if let by = place.by { session.createdBy = .agent(session: by) }
                }
                if session.summary.id == id("204") {
                    session.homeTopic = "export"
                    session.homeName = "Billing export"
                    session.summary.workspace?.id = exportHome.id
                    session.summary.workspace?.name = exportHome.name
                    session.summary.workspace?.repo = nil
                    session.summary.workspace?.worktree = nil
                    session.summary.workspace?.branch = "main"
                    session.worktree = .init(id: exportHome.id, path: exportPath, branch: "main")
                }
                // One in no topic sent out another too.
                if session.summary.id == id("206") { session.createdBy = .agent(session: id("203")) }
                return session
            }
        }

        /// What a hub would do with a mark: the entry changes its place, and one that is done is no longer listed.
        private static func keepMarks(_ coordinator: AppCoordinator, _ domains: [DomainModel]) {
            var entries = Dictionary(uniqueKeysWithValues: domains.enumerated().map { ($1.id, inbox($0)) })
            if ProcessInfo.processInfo.arguments.contains("-cove-ui-approval") {
                coordinator.inbox.sampleCards = demoCards
            }
            let events = coordinator.inbox.sampleEvents
            if let events, let domain = domains.first {
                domain.replaceInbox((entries[domain.id] ?? []) + events.rows(), cursor: nil)
            }
            coordinator.inbox.sample = { item, target, through in
                let id = item.id.entryID
                let state: InboxEntry.State =
                    switch target {
                    case .open: .open
                    case .later: .later
                    case .done: .done
                    }
                guard let domain = domains.first(where: { $0.id == item.id.domainID }) else { return id }
                if item.event != nil { return events?.mark(id, state, through: through, in: domain) ?? id }
                guard let index = entries[domain.id]?.firstIndex(where: { $0.id == id }) else { return id }
                entries[domain.id]?[index].state = state
                let rows = domain === domains.first ? events?.rows() ?? [] : []
                domain.replaceInbox((entries[domain.id] ?? []).filter { $0.state != .done } + rows, cursor: nil)
                return id
            }
        }

        static func makeCoordinator() -> AppCoordinator? {
            guard ProcessInfo.processInfo.arguments.contains(launchFlag),
                let url = Bundle.main.url(forResource: "default", withExtension: "json"),
                let data = try? Data(contentsOf: url),
                let fixture = try? JSONDecoder().decode(Fixture.self, from: data)
            else { return nil }

            let arguments = ProcessInfo.processInfo.arguments
            let sample = arguments.firstIndex(of: "-cove-ui-topic-sample").flatMap {
                arguments.dropFirst($0 + 1).first.flatMap(TopicSample.init(rawValue:))
            }
            let list = arguments.firstIndex(of: "-cove-ui-topic-list").flatMap { arguments.dropFirst($0 + 1).first }
            let primaryDevice = fixture.devices.first?.id
            let domains = ["Workshop", "Lab"].enumerated().compactMap { index, name -> DomainModel? in
                guard let fingerprint = Fingerprint(digest: Data((0..<32).map { UInt8($0 + index) })) else {
                    return nil
                }
                let record = DomainRecord(id: name.lowercased(), name: name, addresses: [], fingerprint: fingerprint)
                // The successful launch shows the live elapsed-time label, just as a connected session does.
                let domain =
                    sample == .success
                    ? DomainModel(record: record)
                    : DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
                var hello = fixture.hello
                hello.hub.name = name
                // Push would ask for permission.
                hello.modules = [.automations, .plugins] + (hasTopics ? [.topics] : []) + (hasInbox ? [.inbox] : [])
                hello.constants.topicReposMax = hasTopics && index == 0 ? SharedConstants.defaults.topicReposMax : nil
                hello.constants.topicRepoNoteMaxChars =
                    hasTopics && index == 0 ? SharedConstants.defaults.topicRepoNoteMaxChars : nil
                domain.apply(.connected(hello))
                domain.apply(.stateChanged(.connected))
                var devices = fixture.devices
                if index == 0, sample == .offline,
                    let source = devices.firstIndex(where: { $0.id == exportHome.device })
                {
                    devices[source].node?.online = false
                }
                domain.replaceDevices(devices, cursor: nil)
                domain.replaceWorkspaces(
                    fixture.workspaces + (index == 0 && hasTopics ? [exportHome] : []), cursor: nil)
                // Keep Workshop full and leave Lab's secondary devices with empty projects to test empty repo rows.
                let sessions =
                    index == 0
                    ? fixture.sessions
                    : fixture.sessions.filter { $0.device == primaryDevice && $0.archivedAt == nil }
                var placed = index == 0 && hasTopics ? inTopics(sessions) : sessions
                if ProcessInfo.processInfo.arguments.contains("-cove-ui-approval"),
                    let origin = placed.firstIndex(where: { $0.summary.id == id("203") })
                {
                    placed[origin].summary.title = "Review the export"
                    placed[origin].summary.state.activity = .idle
                }
                var cards = index == 0 && hasTopics ? topics : []
                if list != nil && !cards.isEmpty { addCards(to: &cards, sessions: &placed) }
                var items = hasInbox ? inbox(index) : []
                if index == 0 && arguments.contains("-cove-ui-card-previews") {
                    previews(&cards, &placed, &items)
                }
                let onlyTopics = ProcessInfo.processInfo.arguments.contains(allInTopicsFlag)
                domain.replaceSessions(onlyTopics ? placed.filter { $0.topic != nil } : placed, cursor: nil)
                domain.replaceTopics(cards, cursor: nil)
                domain.replaceInbox(items, cursor: nil)
                let tasks = fixture.tasks.map { task in
                    var task = task
                    // Lab's failed and nobody has looked.
                    task.unseenFailure = index == 1
                    return task
                }
                domain.replaceTasks(tasks, cursor: nil)
                // Lab's one is signed out.
                var plugins = fixture.plugins.filter { ($0.state == .loginExpired) == (index == 1) }
                if ProcessInfo.processInfo.arguments.contains("-cove-ui-approval") || eventDemo, index == 0,
                    !plugins.isEmpty
                {
                    if eventDemo { plugins[0].id = "mail" }
                    plugins[0].kind = "mail"
                    plugins[0].key = "mail"
                    plugins[0].installedVersion = "0.2.1"
                    plugins[0].tools = []
                    plugins[0].hasSettings = false
                    plugins[0].update = nil
                    plugins[0].icon = "mail"
                    plugins[0].name = "Mail"
                    plugins[0].description = "Read, send and organize mail"
                    plugins[0].account = .init(id: "sample", name: "team@example.org")
                    if accountsDemo { populate(&plugins[0]) }
                }
                domain.plugins.replace(plugins)
                domain.plugins.replace(libraries: index == 0 ? fixture.pluginLibraries : [])
                return domain
            }
            guard !domains.isEmpty else { return nil }
            let coordinator = AppCoordinator(
                appStore: AppStore(domains: domains),
                credentialStore: InMemoryCredentialStore(),
                configStore: list.map { LocalConfigStore(suiteName: "cove.ui.cards.\($0)") }
                    ?? .inMemory(
                        .init(
                            appearance: ProcessInfo.processInfo.arguments.contains("-cove-ui-dark") ? .dark : .system)),
                wsTransport: URLSessionWebSocketTransport()
            )
            if eventDemo, let plugin = domains.first?.plugins.items["mail"] {
                let sessions = domains[0].sessions.values.filter { $0.summary.agent.id != "terminal" }
                    .sorted { $0.summary.id < $1.summary.id }
                coordinator.inbox.sampleEvents = eventFixture(plugin, sessions: sessions.map(\.summary.id))
            }
            if hasInbox { keepMarks(coordinator, domains) }
            if hasTopics {
                // Session pages with their bars, empty: there is no hub to read a conversation from.
                Task {
                    for domain in domains {
                        await coordinator.attachDomain(domain.record, credential: nil, connect: false)
                        if let sample, domain === domains.first, let client = coordinator.client(for: domain.id) {
                            await sample.install(on: client, domain: domain, data: data)
                        }
                    }
                }
            }
            return coordinator
        }
    }

    struct DebugNotification: ViewModifier {
        let coordinator: AppCoordinator
        let open: (NotificationDestination) -> Void

        @Environment(\.scenePhase) private var scenePhase

        func body(content: Content) -> some View {
            content.task(id: scenePhase) {
                let arguments = ProcessInfo.processInfo.arguments
                guard scenePhase == .active, let workshop = coordinator.appStore.domains.first,
                    let lab = coordinator.appStore.domains.last
                else { return }
                if arguments.contains(DebugFixture.notifiedSessionFlag) {
                    open(.session(ScopedSessionID(domainID: workshop.id, sessionID: DebugFixture.sentOutTwice)))
                } else if arguments.contains(DebugFixture.notifiedFlag), let task = lab.automations.first {
                    open(.automation(ScopedTaskID(domainID: lab.id, taskID: task.id)))
                }
            }
        }
    }
#endif

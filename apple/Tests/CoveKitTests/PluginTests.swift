import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// `design/modules.md` §6 “Plugins”: what a plugin's row says, a tool's name in a session, and its events page by page.
@Suite("Plugins")
@MainActor
struct PluginTests {
    private static let now = Date(timeIntervalSince1970: 1_800_000_000)

    private static func plugin(
        _ state: Plugin.State = .running, key: String = "mail", problem: String? = nil, silentDays: Double? = nil,
        version: Int = 1
    ) -> Plugin {
        let last = silentDays.map { Timestamp(rawValue: now.addingTimeInterval(-$0 * 86_400).ISO8601Format()) }
        return Plugin(
            id: "id-\(key)", kind: "mail", key: key, name: "Mail", description: "", installedVersion: "1.0.0",
            state: state, problem: problem, lastEventAt: last, tools: [.init(name: "send", title: "Send a message")],
            hasLogin: true, hasSettings: false, createdAt: .init(rawValue: "2026-12-26T00:00:00.000Z"), version: version
        )
    }

    private static func event(_ id: Int) -> PluginEvent {
        let at = Timestamp(rawValue: "2026-12-26T00:00:00.000Z")
        return PluginEvent(id: "e\(id)", plugin: "p", type: "mail", at: at, receivedAt: at, title: "Mail \(id)")
    }

    @Test func accountProjectionAndTriggersKeepProviderIdentity() {
        var plugin = Self.plugin(.needsLogin)
        let member = Plugin.Account(id: "work", name: "Team", slot: "slot", state: .running, version: 4)
        plugin.accounts = [member]
        let selected = plugin.showing(member)
        #expect(selected.owner == "work")
        #expect(selected.state == .running)
        #expect(selected.version == 4)
        let sources = ["work", "home"].map { PluginAccount(id: "INBOX", name: "Inbox", account: $0) }
        #expect(PluginEventSelection.choices(observed: sources, selected: sources).count == 2)
        var filter = PluginEventSelection(plugin: plugin.id, types: ["mail"], sources: [sources[0]])
        filter.account = member.id
        #expect(PluginEventSelection(filter.trigger) == filter)
        filter.account = nil
        filter.sources = []
        filter.unavailable = true
        #expect(PluginEventSelection(filter.trigger) == filter)
    }

    @Test func mobileTrialsRequireAnObjectAndRespectFileArguments() {
        var tool = PluginTool(
            name: "example", title: "Example", description: "Example",
            inputSchema: [
                "properties": .object([
                    "to": .object(["type": .string("string")]),
                    "file": .object(["type": .string("string"), "format": .string("file")]),
                ]),
                "required": .array([.string("to")]),
            ])
        var form = PluginTrialForm(tool: tool)
        #expect(form.canTry)
        #expect(form.fields.map(\.name) == ["to"])
        #expect(form.parsed?["to"] == .string(""))
        form.arguments = "[]"
        #expect(form.parsed == nil)
        tool.inputSchema["required"] = .array([.string("file")])
        #expect(!PluginTrialForm(tool: tool).canTry)
    }

    @Test func onlyWhatStopsAPluginIsSaid() {
        for state in [Plugin.State.running, .starting] { #expect(Self.plugin(state).trouble(now: Self.now) == nil) }
        #expect(Self.plugin(problem: "Offline").trouble(now: Self.now) == .problem("Offline"))
        let silent = Self.plugin(.loginExpired, silentDays: 2.4).trouble(now: Self.now)
        #expect(silent == .loginExpired(silentDays: 2) && silent?.remedy == .signIn && silent?.isError == true)
        #expect(Self.plugin(.loginExpired).trouble(now: Self.now) == .loginExpired(silentDays: 0))
        #expect(Self.plugin(.failed).trouble(now: Self.now)?.remedy == .restart)
        // Unfinished or turned off is no error, and there is a way on from each.
        let unfinished: [(Plugin.State, PluginTrouble.Remedy)] = [
            (.needsLogin, .signIn), (.needsSettings, .settings), (.disabled, .turnOn),
        ]
        for (state, remedy) in unfinished {
            let trouble = Self.plugin(state).trouble(now: Self.now)
            #expect(trouble?.isError == false && trouble?.remedy == remedy)
        }
    }

    @Test func aPluginsToolIsNamedInThePluginsWords() {
        let plugins = DomainPlugins()
        plugins.replace([Self.plugin(key: "mail-2")])
        let name = { plugins.toolName(for: .init(server: $0, tool: $1)) }
        #expect(name("cove", "mail-2__send") == "Mail · Send a message")
        #expect(name("cove", "mail__send") == nil && name("cove", "mail-2__gone") == nil && name("cove", "x") == nil)
        #expect(name("github", "mail-2__send") == nil)
    }

    @Test func anAnswerNeverTakesTheListBack() {
        let plugins = DomainPlugins()
        plugins.replace([Self.plugin(version: 3)])
        plugins.accept(Self.plugin(.failed, version: 2))
        #expect(plugins.sorted.map(\.state) == [.running])
        plugins.accept(Self.plugin(.failed, version: 3))
        #expect(plugins.sorted.map(\.state) == [.failed])
    }

    @Test func eventFiltersIncludeExpiredSourcesAndUseTheLatestNames() {
        let saved = [PluginAccount(id: "a", name: "Old"), PluginAccount(id: "b", name: "Kept")]
        let observed = [PluginAccount(id: "a", name: "New")]
        let choices = PluginEventSelection.choices(observed: observed, selected: saved)
        #expect(choices.map(\.name) == ["Kept", "New"])
    }

    @Test func emptyInstallationStillReportsStartupFailure() {
        let list = DomainPlugins()
        var plugin = Self.plugin(.needsLogin)
        plugin.accounts = []
        list.replace([plugin])
        #expect(!list.needsAttention)
        #expect(plugin.installationTrouble(now: Self.now) == .needsLogin)
        plugin.state = .failed
        list.replace([plugin])
        #expect(list.needsAttention)
        #expect(plugin.installationTrouble(now: Self.now)?.remedy == .restart)
    }
    @Test func logLineUsesTheDeviceClock() {
        let line = PluginLogsResult.Line(at: "2027-01-01T09:12:33.123Z", text: "started", account: "Work")
        #expect(line.clock == TimeFormatter.clockTime(iso: line.at))
        #expect(!line.clock.contains("T09"))
    }
    @Test func accountSwitchKeepsTheOldPageAndSourcesUntilSuccess() async {
        weak var observed: PluginEventFeed?
        let source = PluginAccount(id: "INBOX", name: "Inbox", account: "A")
        let feed = PluginEventFeed { (account, after) async throws(PluginFailure) in
            if account != nil {
                #expect(observed?.items.map(\.id) == ["e1", "e2"])
                #expect(observed?.sources == [source])
                #expect(observed?.account == nil)
                if account == "missing" { throw PluginFailure(CoveCallError.notConnected) }
            }
            return PluginEventsResult(
                items: [Self.event(account != nil ? 3 : after == nil ? 1 : 2)], next: after == nil ? "more" : nil,
                cursor: Cursor(epoch: 1, seq: 1), sources: [source])
        }
        let list = DomainPlugins()
        observed = feed
        _ = list.history(for: "p", type: "mail") { feed }
        await feed.resume(version: 1, accounts: ["A", "B"])
        await feed.reached(feed.items[0])
        let back = list.history(for: "p", type: "mail") { fatalError("Dropped the history") }
        await back.resume(version: 1, accounts: ["A", "B"])
        #expect(back.items.count == 2)
        await feed.filter("missing")
        #expect(feed.account == nil && feed.failure != nil)
        #expect(feed.items.count == 2 && feed.sources == [source])
        await feed.reload()
        #expect(feed.account == nil && feed.failure == nil && feed.items.count == 1)
        await feed.reached(feed.items[0])
        await feed.filter("B")
        await back.resume(version: 1, accounts: ["A", "B"])
        #expect(feed.account == "B" && feed.items.map(\.id) == ["e3"] && feed.failure == nil)
    }
    @Test func refreshDuringAccountSwitchUsesTheLatestChoice() async {
        weak var observed: PluginEventFeed?
        var reads: [String?] = []
        let feed = PluginEventFeed { (account, _) async throws(PluginFailure) in
            reads.append(account)
            let sequence = reads.count
            if sequence == 2 {
                #expect(observed?.account == "A")
                await observed?.resume(version: 2, accounts: ["A", "B"])
            }
            if sequence == 4 { await observed?.reload() }
            var event = Self.event(sequence)
            event.account = account.map { PluginAccount(id: $0, name: $0) }
            return PluginEventsResult(items: [event], cursor: Cursor(epoch: 1, seq: 1))
        }
        observed = feed
        await feed.filter("A")
        await feed.filter("B")
        #expect(reads == ["A", "B", "B"])
        #expect(feed.account == "B" && feed.items.first?.account?.id == "B")
        #expect(feed.items.first?.id == "e3")
        await feed.filter(nil)
        #expect(reads.suffix(2).allSatisfy { $0 == nil })
        #expect(feed.account == nil && feed.items.first?.id == "e5")
    }

    @Test func eventsAreReadAPageAtATime() async {
        var asked: [String?] = []
        let feed = PluginEventFeed { (_, after) async throws(PluginFailure) in
            asked.append(after)
            if after == "last" { throw PluginFailure(CoveCallError.notConnected) }
            let ids = after == nil ? [5, 4] : [3, 2]
            return PluginEventsResult(
                items: ids.map(Self.event), next: after == nil ? "more" : "last", cursor: Cursor(epoch: 1, seq: 1))
        }
        await feed.reload()
        #expect(feed.items.map(\.id) == ["e5", "e4"] && feed.isLoaded)
        await feed.reached(feed.items[0])
        #expect(asked == [nil])
        await feed.reached(feed.items[1])
        #expect(feed.items.map(\.id) == ["e5", "e4", "e3", "e2"])
        // What was read stays when reading on fails.
        await feed.reached(feed.items[3])
        #expect(feed.items.count == 4 && feed.failure?.reason == .hubUnreachable)
        await feed.reload()
        #expect(asked == [nil, "more", "last", nil] && feed.items.count == 2 && feed.failure == nil)
    }

    // MARK: Libraries and installing

    private static func manifest(
        _ id: String, version: String = "1.0.0", hosts: [String] = [], config: [PluginConfigField] = [],
        events: [PluginEventType] = [], tools: [PluginTool] = []
    ) -> PluginManifest {
        PluginManifest(
            schema: 1, id: id, name: id.capitalized, description: "A plugin", version: version, server: ["bun"],
            hosts: hosts,
            login: true, config: config, events: events, tools: tools)
    }

    private static func library(_ id: String, _ manifests: [PluginManifest]) -> PluginLibrary {
        PluginLibrary(
            id: id, url: "https://example.com/\(id)", name: id, single: false,
            offers: manifests.map { PluginOffer(path: "plugins/\($0.id)", manifest: $0) }, skipped: [],
            checkedAt: .init(rawValue: "2026-12-26T00:00:00.000Z"))
    }

    @Test func aLibraryOffersWhatIsNotInstalled() throws {
        let plugins = DomainPlugins()
        #expect(plugins.offered.isEmpty)
        plugins.replace(libraries: [
            Self.library("one", [Self.manifest("mail", version: "2.0.0"), Self.manifest("rss")]),
            Self.library("two", [Self.manifest("mail")]),
        ])
        #expect(
            plugins.offered.map { $0.plugins.map(\.offer.path) } == [
                ["plugins/mail", "plugins/rss"], ["plugins/mail"],
            ])
        var installed = Self.plugin(key: "mail-2")
        installed.library = "one"
        plugins.replace([installed])
        // One like it is installed, whatever it is called; a library with nothing more to offer is not shown.
        #expect(plugins.offered.map { $0.plugins.map(\.offer.path) } == [["plugins/rss"]])
        let update = try #require(plugins.offered(for: installed))
        #expect(update.offer.manifest.version == "2.0.0")
        #expect(update.source == .library(.init(library: "one", path: "plugins/mail")))
        #expect(plugins.offered(ScopedOfferID(domainID: "d", offered: update)) == update)

        // A library's answer takes its place; forgotten, its plugins stay.
        plugins.accept(Self.library("two", [Self.manifest("rss")]))
        #expect(plugins.libraries?.map(\.id) == ["one", "two"] && plugins.offered.count == 2)
        plugins.replace(libraries: [])
        #expect(plugins.offered(for: installed) == nil && plugins.items.count == 1)
    }

    @Test func anotherAccountGetsAShortNameThatIsFree() {
        let plugins = DomainPlugins()
        plugins.replace([Self.plugin(key: "mail"), Self.plugin(key: "mail-2")])
        #expect(plugins.freeKey(for: "mail") == "mail-3")
        let long = String(repeating: "a", count: 20)
        #expect(plugins.freeKey(for: long) == String(repeating: "a", count: 18) + "-2")
        for key in ["mail", "mail-3", "a1"] { #expect(PluginRules.validKey(key)) }
        for key in ["", "Mail", "2mail", "mail_2", long + "a"] { #expect(!PluginRules.validKey(key)) }
    }

    @Test func anUpdateSaysWhatItAdds() throws {
        let team = PluginConfigField(key: "team", label: "Team", type: .text)
        let before = Self.manifest(
            "mail", hosts: ["a.com"], config: [team], events: [.init(type: "mail", name: "New mail")])
        #expect(PluginAdditions(from: before, to: before) == nil)
        var after = before
        after.version = "2.0.0"
        after.hosts = ["b.com"]
        after.config[0].required = true
        after.events.append(.init(type: "bounce", name: "Bounced"))
        after.tools = [.init(name: "send", title: "Send", description: "Sends", inputSchema: [:])]
        let added = try #require(PluginAdditions(from: before, to: after))
        #expect(added.hosts == ["b.com"] && added.events == ["Bounced"])
        #expect(added.tools == ["Send"] && added.settings == ["Team"])
    }

    @Test func aLongRequestOutlivesTheConnection() async throws {
        let running = CoveCallError.rpc(
            .init(rpcError: RPCError(code: -32009, message: "", data: .object(["name": "request_in_progress"]))))
        func follow(attempts: Int = 5, _ answers: [CoveCallError?]) async throws -> Int {
            var (sent, pauses) = (0, 0)
            _ = try await LongPluginRequest.follow(
                attempts: attempts, pause: { pauses += 1 },
                send: { again in
                    #expect(again == (sent > 0))
                    sent += 1
                    if let error = answers[min(sent, answers.count) - 1] { throw error }
                    return true
                })
            #expect(pauses == sent - 1)
            return sent
        }
        #expect(try await follow([nil]) == 1)
        #expect(try await follow([.disconnected, .notConnected, running, .notConnected, running, nil]) == 6)
        // The time ran out while the phone slept; the hub had finished, or is still at it.
        #expect(try await follow([.timedOut, nil]) == 2)
        #expect(try await follow([.timedOut, running, .timedOut, running, nil]) == 5)
        // Never sent, still not done after all that time, or the hub stays away: a failure.
        for answers in [[CoveCallError.notConnected], [running], [.disconnected], [.timedOut]] {
            await #expect(throws: CoveCallError.self) { try await follow(answers) }
        }
    }

    @Test func settingsGoBackAsThePluginDeclaredThem() throws {
        let form = PluginSettingsForm(
            coordinator: AppCoordinator(
                credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
                wsTransport: IdleWebSocketTransport()),
            domain: DomainModel(
                record: DomainRecord(
                    id: "d", name: "D", addresses: [],
                    fingerprint: try #require(Fingerprint(digest: Data(repeating: 1, count: 32))))
            ),
            plugin: "id-mail")
        #expect(!form.isLoaded && !form.canSave)
        form.show(
            PluginGetResult(
                plugin: Self.plugin(),
                manifest: Self.manifest(
                    "mail",
                    config: [
                        .init(key: "feeds", label: "Feeds", type: .list, required: true),
                        .init(
                            key: "every", label: "Every", type: .select,
                            options: [.init(value: "1", label: "1 minute"), .init(value: "5", label: "5 minutes")]),
                    ]), settings: ["every": "9", "feeds": ["a"]]))
        #expect(form.isLoaded && !form.hasChanges)
        // No longer offered, but chosen: it can still be seen and taken out.
        #expect(form.choices("every").map(\.value) == ["1", "5", "9"] && form.choices("feeds").isEmpty)
        // An empty line stays while it is typed, and is no entry.
        form.set("feeds", lines: "a\n")
        #expect(form.list("feeds") == ["a", ""] && !form.hasChanges)
        form.set("feeds", lines: " a \nb\n")
        #expect(form.hasChanges)
        form.toggle("5", in: "days")
        form.toggle("6", in: "days")
        form.toggle("5", in: "days")
        #expect(form.list("days") == ["6"])
        #expect(
            PluginSettingsForm.cleaned(["feeds": [" a ", "", "b"], "on": true]) == ["feeds": ["a", "b"], "on": true])
        for empty in [nil, "", [], ["", " "]] as [JSONValue?] { #expect(!PluginSettingsForm.isSet(empty)) }
        for set in [false, "x", ["", "x"]] as [JSONValue] { #expect(PluginSettingsForm.isSet(set)) }
    }

    /// Against a hub: what the pages ask for, in order, and what the domain shows afterwards.
    @Test(.timeLimit(.minutes(1)))
    func installingThroughTheHub() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: server))
        await server.restart(with: [.plugins])
        try await coordinator.attachFixtureDomain(try fixture.makeDomainRecord(), token: "tok-1")
        while !(await server.watchedTopics.contains("plugins")) {
            try Task.checkCancellation()
            await Task.yield()
        }
        let domain = try #require(coordinator.appStore.domains.first)
        let rss = Self.library("one", [Self.manifest("rss")])

        // A repository is told apart from a hub that can't be reached.
        await server.reject(CoveOps.pluginLibraryAdd.name, name: "library_unreachable", reason: "not_found")
        await #expect(throws: PluginFailure.self) {
            do throws(PluginFailure) {
                _ = try await coordinator.addPluginLibrary("https://example.com/none", in: domain)
            } catch {
                #expect(error.reason == .noRepository && error.details == "library_unreachable · not_found")
                throw error
            }
        }
        try await server.reply(CoveOps.pluginLibraryAdd.name, with: PluginLibraryAddResult(library: rss))
        _ = try await coordinator.addPluginLibrary("https://example.com/one", in: domain)
        let offered = try #require(domain.plugins.offered.first?.plugins.first)

        var added = Self.plugin(.needsSettings, key: "rss")
        added.kind = "rss"
        added.library = "one"
        try await server.reply(CoveOps.pluginInstall.name, with: PluginInstallResult(plugin: added))
        #expect(try await coordinator.installPlugin(offered, in: domain) == added)
        #expect(domain.plugins.items[added.id] == added && domain.plugins.offered.isEmpty)
        let install = try #require(await server.calls[CoveOps.pluginInstall.name]?.first)
        #expect(install["source"] == ["from": "library", "library": "one", "path": "plugins/rss"])
        #expect(install["key"] == nil && install["request_id"]?.stringValue?.isEmpty == false)

        // Asked again while the hub is at it, it is the same request: nothing is installed twice.
        await server.reject(CoveOps.pluginInstall.name, name: "request_in_progress")
        try await server.reply(CoveOps.pluginInstall.name, with: PluginInstallResult(plugin: added))
        let params = PluginInstallParams(requestID: "r", source: offered.source)
        let answer = try await coordinator.longPluginCall(CoveOps.pluginInstall, params, in: domain, pause: {})
        #expect(answer.plugin == added)
        #expect(await server.calls[CoveOps.pluginInstall.name]?.suffix(2).map { $0["request_id"] } == ["r", "r"])

        // An update that asks for more comes back to be said first; nothing was updated.
        let details = PluginGetResult(plugin: added, manifest: Self.manifest("rss"), settings: [:])
        try await server.reply(CoveOps.pluginGet.name, with: details)
        let more = OfferedPlugin(
            library: rss, offer: .init(path: "plugins/rss", manifest: Self.manifest("rss", hosts: ["b.com"])))
        #expect(try await coordinator.startUpgrade(of: added.id, to: more, in: domain)?.hosts == ["b.com"])
        #expect(await server.calls[CoveOps.pluginUpgrade.name] == nil)

        try await server.reply(CoveOps.pluginRemove.name, with: Empty())
        try await coordinator.removePlugin(added.id, in: domain)
        try await coordinator.removePlugin(added.id, withData: true, in: domain)
        #expect(await server.calls[CoveOps.pluginRemove.name]?.map { $0["delete_data"] } == [nil, true])
        #expect(domain.plugins.items[added.id] == nil && domain.plugins.offered.count == 1)
    }
}

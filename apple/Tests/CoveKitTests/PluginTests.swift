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

    @Test func onlyWhatStopsAPluginIsSaid() {
        for state in [Plugin.State.running, .starting] { #expect(Self.plugin(state).trouble(now: Self.now) == nil) }
        #expect(Self.plugin(problem: "Offline").trouble(now: Self.now) == .problem("Offline"))
        let silent = Self.plugin(.loginExpired, silentDays: 2.4).trouble(now: Self.now)
        #expect(silent == .loginExpired(silentDays: 2) && silent?.remedy == .signIn && silent?.isError == true)
        #expect(Self.plugin(.loginExpired).trouble(now: Self.now) == .loginExpired(silentDays: 0))
        #expect(Self.plugin(.failed).trouble(now: Self.now)?.remedy == .restart)
        // Unfinished or turned off is no error, and settings are the desktop's.
        for state in [Plugin.State.needsLogin, .needsSettings, .disabled] {
            #expect(Self.plugin(state).trouble(now: Self.now)?.isError == false)
        }
        #expect(Self.plugin(.needsSettings).trouble(now: Self.now)?.remedy == nil)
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

    @Test func eventsAreReadAPageAtATime() async {
        var asked: [String?] = []
        let feed = PluginEventFeed { (after) async throws(PluginFailure) in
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
}

import Foundation
import Testing

@testable import CoveKit

/// What the hubs hear about where the user is: what is done here, not that the app is open.
@Suite("Presence", .timeLimit(.minutes(1)))
@MainActor
struct PresenceReporterTests {
    private final class Clock {
        var now = Date(timeIntervalSince1970: 1_000)
    }

    private func harness(_ module: HubModule = .push) async throws -> (
        h: MenuHarness, presence: PresenceReporter, clock: Clock
    ) {
        let h = try await MenuHarness.connected()
        var hello = h.server.fixture.hello
        hello.modules = [module]
        h.domain.apply(.connected(hello))
        let clock = Clock()
        let presence = h.coordinator.presence
        presence.now = { clock.now }
        await presence.calls?.value
        return (h, presence, clock)
    }

    /// The reports since the last look, as “here: session”.
    private func heard(_ h: MenuHarness, after count: inout Int) async -> [String] {
        await h.coordinator.presence.calls?.value
        let all = await h.server.calls[CoveOps.presenceReport.name] ?? []
        defer { count = all.count }
        return all.dropFirst(count).map {
            "\($0["active"]?.boolValue == true ? "here" : "away"): \($0["foreground_session"]?.stringValue ?? "-")"
        }
    }

    @Test func aUserWhoGoesOnIsToldOfNowAndThen() async throws {
        let (h, presence, clock) = try await harness()
        var count = 0
        _ = await heard(h, after: &count)
        h.coordinator.setAppActive(true)
        #expect(await heard(h, after: &count) == ["here: -"])
        h.coordinator.appStore.activeSessionID = h.detail.scopedID
        presence.report()
        #expect(
            await heard(h, after: &count) == ["here: \(h.row.summary.id)"], "Another session on screen is said at once")
        clock.now += 10
        presence.touch()
        #expect(await heard(h, after: &count).isEmpty, "Not at every touch")
        clock.now += 20
        presence.refresh()
        #expect(await heard(h, after: &count) == ["here: \(h.row.summary.id)"])
        clock.now += 30
        presence.refresh()
        #expect(await heard(h, after: &count).isEmpty, "Nothing was touched since")
    }

    @Test func anAppLeftOpenCountsAsLeft() async throws {
        let (h, presence, clock) = try await harness(.inbox)
        var count = 0
        h.coordinator.appStore.activeSessionID = h.detail.scopedID
        h.coordinator.setAppActive(true)
        _ = await heard(h, after: &count)
        clock.now += 180
        presence.refresh()
        #expect(await heard(h, after: &count) == ["away: -"])
        presence.refresh()
        presence.report()
        #expect(await heard(h, after: &count) == ["away: -"], "Said again only when asked to")
        presence.touch()
        #expect(await heard(h, after: &count) == ["here: \(h.row.summary.id)"], "The first touch brings the user back")
        h.coordinator.setAppActive(false)
        #expect(await heard(h, after: &count) == ["away: -"])
        clock.now += 60
        presence.refresh()
        #expect(await heard(h, after: &count).isEmpty)
    }

    @Test func aHubThatDoesNotAskIsNotTold() async throws {
        let (h, presence, _) = try await harness()
        var hello = h.server.fixture.hello
        hello.modules = []
        h.domain.apply(.connected(hello))
        var count = 0
        _ = await heard(h, after: &count)
        presence.touch()
        presence.report()
        #expect(await heard(h, after: &count).isEmpty)
    }
}

import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// `design/inbox.md` §6 “Plugin events”: what a card hands over and how often, its pages, and the lists it picks from.
@Suite("Plugin events", .timeLimit(.minutes(1)))
@MainActor
struct PluginEventTests {
    private static func event(_ id: Int, entry: String? = nil) -> PluginEvent {
        let at: Timestamp = "2026-12-07T01:00:00.000Z"
        return PluginEvent(
            id: "e\(id)", plugin: "p", type: "mail", at: at, receivedAt: at, title: "Mail \(id)", entry: entry)
    }

    private static func page(_ ids: ClosedRange<Int>, next: String? = nil) -> PluginEventsResult {
        PluginEventsResult(items: ids.map { event($0) }, next: next, cursor: Cursor(epoch: 1, seq: 1))
    }

    /// Requests that are answered when the test says.
    @MainActor private final class Held<Asked, Answer: Sendable> {
        private(set) var asked: [Asked] = []
        private var waiting: [CheckedContinuation<Answer, any Error>] = []

        func ask(_ question: Asked) async throws -> Answer {
            try await withCheckedThrowingContinuation {
                asked.append(question)
                waiting.append($0)
            }
        }
        func answer(_ index: Int, _ result: Result<Answer, any Error>) { waiting[index].resume(with: result) }
        func wait(for count: Int) async { while asked.count < count { await Task.yield() } }
    }

    // MARK: Lists

    @Test func anEventsPageStandsUntilTheNextIsThereOrCouldNotBeRead() async {
        let hub = Held<String, PluginEventsResult>()
        let pages = EventPages(after: "e0") { try await hub.ask($0) }
        let first = Task { await pages.open() }
        await hub.wait(for: 1)
        hub.answer(0, .success(Self.page(1...10, next: "e10")))
        await first.value
        #expect(pages.items.count == 10 && pages.hasNext && !pages.hasPrevious)
        let failed = Task { await pages.forward() }
        await hub.wait(for: 2)
        #expect(pages.items.first?.id == "e1" && pages.offset == 0)
        hub.answer(1, .failure(CoveCallError.timedOut))
        await failed.value
        #expect(pages.items.first?.id == "e1" && pages.failure != nil)
        let second = Task { await pages.forward() }
        await hub.wait(for: 3)
        hub.answer(2, .success(Self.page(11...13)))
        await second.value
        #expect(pages.items.count == 3 && pages.offset == 10 && !pages.hasNext && pages.failure == nil)
        #expect(hub.asked == ["e0", "e10", "e10"])
    }

    @Test func aSearchKeepsWhatItFoundAndDropsALateAnswer() async {
        typealias Choice = EventDestination.Choice
        let hub = Held<String, DestinationList.Page>()
        let current = Choice(id: "now", title: "Now")
        let list = DestinationList(.topic, selected: current) { query, _ in try await hub.ask(query) }
        let all = Task { await list.search("") }
        await hub.wait(for: 1)
        hub.answer(0, .success(([Choice(id: "a", title: "A")], nil)))
        await all.value
        #expect(list.items.map(\.id) == ["now", "a"])
        let one = Task { await list.search("w") }
        await hub.wait(for: 2)
        let two = Task { await list.search("we") }
        await hub.wait(for: 3)
        #expect(list.items.map(\.id) == ["now", "a"])
        hub.answer(2, .success(([Choice(id: "web", title: "Web")], nil)))
        await two.value
        hub.answer(1, .success(([Choice(id: "late", title: "Late")], nil)))
        await one.value
        #expect(list.items.map(\.id) == ["web"] && list.failure == nil)
    }

    @Test func theLastPressOfPutInInboxCounts() async {
        let hub = Held<PluginUpdateParams.Inbox, Bool>()
        let rule = EventRule(type: "mail") { (wanted) async throws(PluginFailure) in
            do { _ = try await hub.ask(wanted) } catch { throw PluginFailure(error) }
        }
        rule.turn(true)
        #expect(rule.shown != nil && rule.now == nil)
        await hub.wait(for: 1)
        rule.turn(false)
        rule.turn(true)
        hub.answer(0, .success(true))
        await hub.wait(for: 2)
        #expect(hub.asked.map(\.enabled) == [true, true] && rule.now != nil)
        let last = rule.sending
        hub.answer(1, .success(true))
        await last?.value
        // Refused, it is again what the hub has.
        rule.turn(false)
        #expect(rule.shown == nil && rule.now != nil)
        await hub.wait(for: 3)
        let refused = rule.sending
        hub.answer(2, .failure(CoveCallError.timedOut))
        await refused?.value
        #expect(rule.shown != nil && rule.failure != nil && !rule.failedOnSources)
        // One refused when another was pressed since is not told: that one decides.
        rule.turn(false)
        await hub.wait(for: 4)
        rule.turn(true)
        hub.answer(3, .failure(CoveCallError.timedOut))
        await hub.wait(for: 5)
        #expect(rule.shown != nil && rule.failure == nil)
        let decided = rule.sending
        hub.answer(4, .success(true))
        await decided?.value
        #expect(rule.now != nil && rule.failure == nil)
    }

    // MARK: Handing over

    private func card(
        _ h: MenuHarness, entry: String?, count: Int? = nil, receipt: String? = nil
    ) async throws -> PluginEventCard {
        let mail = PluginEventType(type: "mail", name: "New mail", prompt: "Draft a reply.")
        let info = PluginGetResult(
            plugin: Plugin(
                id: "p", kind: "mail", key: "mail", name: "Mail", description: "Mail", installedVersion: "1.0.0",
                state: .running, tools: [], hasLogin: false, hasSettings: false, createdAt: "2026-12-07T01:00:00.000Z",
                version: 1),
            manifest: PluginManifest(
                schema: 1, id: "mail", name: "Mail", description: "Mail", version: "1.0.0", server: ["mail"],
                events: [mail]),
            settings: [:])
        var page = PluginEventsResult(items: [Self.event(3, entry: entry)], cursor: Cursor(epoch: 1, seq: 1))
        page.destinations = .init(
            hasSessions: true, hasTopics: true, previous: .init(kind: .topic, id: "t", title: "Reviews", lead: "lead"))
        (page.entryCount, page.deliveryID) = (count, receipt)
        try await h.server.reply(CoveOps.pluginGet.name, with: info)
        try await h.server.reply(CoveOps.pluginEvents.name, with: page)
        let card = PluginEventCard(coordinator: h.coordinator, domain: h.domain, plugin: "p", id: "e3", entry: entry)
        await card.read()
        try #require(
            card.content != nil, "\(card.unread?.details ?? "") \(card.unread.map { "\($0.reason)" } ?? "gone")")
        return card
    }

    private func sent(_ h: MenuHarness) async -> [JSONValue] { await h.server.calls[CoveOps.pluginDeliver.name] ?? [] }

    @Test func aCardHandsOverWhatItShowedAndAgainOnTheReceipt() async throws {
        let h = try await MenuHarness.connected()
        let card = try await card(h, entry: "row", count: 13)
        #expect(card.content?.earlier == 12 && card.destination.topic?.id == "t")
        await h.server.reject(CoveOps.pluginDeliver.name, name: "result_unknown")
        await h.server.reject(CoveOps.pluginDeliver.name, name: "unavailable")
        try await h.server.reply(
            CoveOps.pluginDeliver.name, with: PluginDeliverResult(session: "lead", inputID: "first"))
        try await h.server.reply(
            CoveOps.pluginDeliver.name, with: PluginDeliverResult(session: "lead", inputID: "second"))
        card.write("Look at this")
        #expect(await card.send() == nil && card.draft.unanswered && card.text == "Look at this")
        #expect(await card.send() == nil && !card.draft.unanswered && card.draft.failure != nil)
        #expect(await card.send()?.sessionID == "lead")
        #expect(card.text.isEmpty && card.entry == nil && card.session?.sessionID == "lead")
        card.write("And this")
        #expect(await card.send() != nil)
        let calls = await sent(h)
        try #require(calls.count == 4)
        #expect(calls[0] == calls[1], "without an answer it is the same request, word for word")
        #expect(calls[1]["request_id"] != calls[2]["request_id"])
        #expect(calls[2]["entry"]?.stringValue == "row" && calls[2]["through"]?.stringValue == "e3")
        #expect(calls[2]["events"] == nil && calls[2]["version"] == nil)
        #expect(calls[3]["again"]?.stringValue == "first" && calls[3]["entry"] == nil && calls[3]["events"] == nil)
    }

    @Test func sentWithNothingWrittenItIsSentAgainAsItWas() async throws {
        let h = try await MenuHarness.connected()
        let card = try await card(h, entry: "row")
        await h.server.reject(CoveOps.pluginDeliver.name, name: "result_unknown")
        try await h.server.reply(
            CoveOps.pluginDeliver.name, with: PluginDeliverResult(session: "lead", inputID: "first"))
        card.begin()
        card.write("")
        #expect(await card.send() == nil && card.draft.unanswered && card.answering)
        // The keyboard is back in the box.
        card.begin()
        #expect(card.text.isEmpty)
        #expect(await card.send()?.sessionID == "lead")
        let calls = await sent(h)
        #expect(calls.count == 2 && calls.first == calls.last && calls.first?["text"] == nil)
    }

    @Test func anotherDeviceThatWasFirstIsNotAnError() async throws {
        let h = try await MenuHarness.connected()
        let card = try await card(h, entry: nil, receipt: "before")
        await h.server.reject(
            CoveOps.pluginDeliver.name, name: "conflict", more: ["session": "other", "input_id": "theirs"])
        card.write("Mine")
        #expect(await card.send()?.sessionID == "other")
        #expect(card.draft.failure == nil && card.text == "Mine")
        let calls = await sent(h)
        #expect(calls.first?["again"]?.stringValue == "before")
        #expect(calls.first?["events"]?.arrayValue?.compactMap(\.stringValue) == ["e3"])
    }

    @Test func theSuggestionCountsOnlyOnceItIsSentOrChanged() async throws {
        let h = try await MenuHarness.connected()
        let card = try await card(h, entry: "row")
        #expect(card.text.isEmpty && !card.answering)
        card.begin()
        #expect(card.text == "Draft a reply." && card.answering)
        card.end()
        #expect(card.text.isEmpty && !card.answering)
        card.begin()
        card.write("Ask for Monday")
        card.end()
        #expect(card.answering)
        // Closed and opened again it is as it was left, on the row's own card.
        let again = PluginEventCard(coordinator: h.coordinator, domain: h.domain, plugin: "p", id: "e4", entry: "row")
        #expect(again.text == "Ask for Monday")
    }
}

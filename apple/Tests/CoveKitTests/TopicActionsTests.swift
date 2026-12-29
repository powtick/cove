import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Making and changing topics: which request goes out, and what is left when the hub refuses.
@Suite("Topic actions", .timeLimit(.minutes(1)))
@MainActor
struct TopicActionsTests {
    private static let made = "2026-12-29T00:00:00.000Z"

    private func topic(_ name: String, main: String, version: Int = 1) -> SessionTopic {
        SessionTopic(
            id: "t1", name: name, mainSession: main, open: 1, waiting: 0, closed: 0, version: version,
            createdAt: .init(rawValue: Self.made), updatedAt: .init(rawValue: Self.made))
    }

    /// A domain whose hub has topics, and one of its topics on `h.row`.
    private func harness(withTopic: Bool = true) async throws -> (h: MenuHarness, topic: TopicEntry?) {
        let h = try await MenuHarness.connected()
        var hello = h.server.fixture.hello
        hello.modules = [.topics]
        h.domain.apply(.connected(hello))
        h.domain.replaceTopics(withTopic ? [topic("Billing", main: h.row.summary.id)] : [], cursor: nil)
        return (h, h.domain.topicEntries.first)
    }

    private func sent(_ method: String, _ h: MenuHarness) async -> [JSONValue] { await h.server.calls[method] ?? [] }

    @Test func aSessionThatIsThereBecomesTheMainOne() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator, from: h.detail.scopedID)
        #expect(form.main == .existing && form.picked == h.detail.scopedID && !form.name.isEmpty)
        form.name = "   "
        #expect(!form.canCreate)
        form.name = "  Billing "
        try await h.server.reply(
            CoveOps.topicCreate.name, with: TopicCreateResult(topic: topic("Billing", main: h.row.summary.id)))
        #expect(await form.create() == h.detail.scopedID)
        let call = try #require(await sent(CoveOps.topicCreate.name, h).first)
        #expect(call["session"]?.stringValue == h.row.summary.id && call["name"]?.stringValue == "Billing")
        #expect(h.domain.topicEntries.map(\.name) == ["Billing"])
    }

    @Test func aRefusalKeepsTheFormAsItWas() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator, from: h.detail.scopedID)
        form.name = "Billing"
        await h.server.reject(CoveOps.topicCreate.name, name: "conflict")
        #expect(await form.create() == nil)
        #expect(form.failure != nil && !form.saving && form.name == "Billing" && h.domain.topicEntries.isEmpty)
        form.picked = h.detail.scopedID
        #expect(form.failure == nil, "Another choice takes the reason away")
    }

    /// A new main session needs no first message, and is started and named in one request.
    @Test func aNewMainSessionStartsWithItsTopic() async throws {
        let (h, _) = try await harness(withTopic: false)
        h.coordinator.appStore.activeSessionID = h.detail.scopedID
        let form = TopicFormModel(coordinator: h.coordinator)
        #expect(form.main == .fresh && !form.canCreate)
        form.name = "Billing"
        await form.box.loadModelMenu()
        #expect(form.box.draftText.isEmpty && form.canCreate)
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(
            CoveOps.topicStart.name,
            with: TopicStartResult(session: session, topic: topic("Billing", main: h.row.summary.id)))
        #expect(await form.create()?.sessionID == h.row.summary.id)
        let call = try #require(await sent(CoveOps.topicStart.name, h).first)
        #expect(call["topic_name"]?.stringValue == "Billing" && call["first_input"] == nil)
        #expect(await sent(CoveOps.sessionCreate.name, h).isEmpty)
        #expect(h.domain.topicEntries.map(\.main) == [h.detail.scopedID])
    }

    @Test func renamingSendsTheVersionItRead() async throws {
        let (h, entry) = try await harness()
        let billing = try #require(entry)
        await h.coordinator.renameTopic(billing, to: " Billing ")
        #expect(await sent(CoveOps.topicRename.name, h).isEmpty, "The same name is no change")
        await h.server.reject(CoveOps.topicRename.name, name: "conflict")
        await h.coordinator.renameTopic(billing, to: "Export")
        #expect(h.coordinator.topicFailure?.reason == .changedElsewhere)
        #expect(h.domain.topicEntries.map(\.name) == ["Billing"])
        try await h.server.reply(
            CoveOps.topicRename.name,
            with: TopicCreateResult(topic: topic("Export", main: h.row.summary.id, version: 2)))
        await h.coordinator.renameTopic(billing, to: "Export")
        #expect(h.coordinator.topicFailure == nil && h.domain.topicEntries.map(\.name) == ["Export"])
        #expect(await sent(CoveOps.topicRename.name, h).last?["version"]?.intValue == 1)
    }

    @Test func dissolvingSaysWhetherTheSessionsCloseToo() async throws {
        let (h, entry) = try await harness()
        let billing = try #require(entry)
        await h.server.reject(CoveOps.topicDissolve.name, name: "internal")
        #expect(await h.coordinator.dissolveTopic(billing, closing: false) == false)
        #expect(h.coordinator.topicFailure != nil && h.domain.topicEntries.count == 1)
        try await h.server.reply(CoveOps.topicDissolve.name, with: Empty())
        #expect(await h.coordinator.dissolveTopic(billing, closing: true))
        #expect(h.domain.topicEntries.isEmpty)
        #expect(
            await sent(CoveOps.topicDissolve.name, h).map { $0["close_sessions"]?.boolValue } == [false, true])
    }

    /// The next main session starts at the former one's place with a message that names it; when another device was
    /// first, the reason says so.
    @Test func replacingNamesTheOneItTakesOverFrom() async throws {
        let (h, entry) = try await harness()
        let billing = try #require(entry)
        let page = h.coordinator.replacement(for: billing)
        await page.loadModelMenu()
        #expect(page.draftText.contains(h.row.summary.id) && page.canSend)
        #expect(page.target?.deviceID == h.row.device && page.agent?.id == h.row.summary.agent.id)
        await h.server.reject(CoveOps.topicReplace.name, name: "conflict")
        #expect(await page.create() == nil)
        #expect(page.failure?.action == .replaced && !page.draftText.isEmpty)
        let call = try #require(await sent(CoveOps.topicReplace.name, h).first)
        #expect(call["topic"]?.stringValue == "t1" && call["replaces"]?.stringValue == h.row.summary.id)
        #expect(call["first_input"] != nil)
    }
}

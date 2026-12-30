import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Making and changing topics: which request goes out, and what is left when the hub refuses.
@Suite("Topic actions", .timeLimit(.minutes(1)))
@MainActor
struct TopicActionsTests {
    private static let made = "2026-12-29T00:00:00.000Z"

    func topic(_ name: String, main: String, version: Int = 1) -> SessionTopic {
        SessionTopic(
            id: "t1", name: name, mainSession: main, open: 1, waiting: 0, closed: 0, version: version,
            createdAt: .init(rawValue: Self.made), updatedAt: .init(rawValue: Self.made))
    }

    /// A domain whose hub has topics, and one of its topics on `h.row`.
    func harness(withTopic: Bool = true, homes: Bool = false) async throws -> (
        h: MenuHarness, topic: TopicEntry?
    ) {
        let h = try await MenuHarness.connected()
        var hello = h.server.fixture.hello
        hello.modules = [.topics]
        hello.constants.topicReposMax = homes ? SharedConstants.defaults.topicReposMax : nil
        h.domain.apply(.connected(hello))
        h.domain.replaceTopics(withTopic ? [topic("Billing", main: h.row.summary.id)] : [], cursor: nil)
        return (h, h.domain.topicEntries.first)
    }

    func sent(_ method: String, _ h: MenuHarness) async -> [JSONValue] { await h.server.calls[method] ?? [] }

    @Test func aSessionThatIsThereBecomesTheMainOne() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator, from: h.detail.scopedID)
        #expect(form.picked == h.detail.scopedID && !form.name.isEmpty && form.name == form.defaultName)
        form.name = "  Billing "
        try await h.server.reply(
            CoveOps.topicCreate.name, with: TopicCreateResult(topic: topic("Billing", main: h.row.summary.id)))
        #expect(await form.create() == h.detail.scopedID)
        let call = try #require(await sent(CoveOps.topicCreate.name, h).first)
        #expect(call["session"]?.stringValue == h.row.summary.id && call["name"]?.stringValue == "Billing")
        #expect(h.domain.topicEntries.map(\.name) == ["Billing"])
    }

    /// A new session leads it until one that is there is picked; with the name emptied the topic is called as the session is.
    @Test func oneFromTheListNeedsNoName() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator)
        #expect(form.picked == nil && form.name.isEmpty)
        #expect(await form.create() == nil, "Nothing is made of a session still to be started")
        #expect(form.existing.map(\.scopedID).contains(h.detail.scopedID))
        form.pick(h.detail.scopedID)
        form.name = " "
        try await h.server.reply(
            CoveOps.topicCreate.name, with: TopicCreateResult(topic: topic("Billing", main: h.row.summary.id)))
        #expect(await form.create() == h.detail.scopedID)
        let calls = await sent(CoveOps.topicCreate.name, h)
        #expect(calls.count == 1 && calls.first?["name"]?.stringValue == form.defaultName)
        #expect(!form.defaultName.isEmpty)
    }

    /// Picking a session puts its title in as the name, in place of the one picked before; what the user wrote stays.
    @Test func pickingPutsTheTitleIn() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator)
        let sessions = form.existing.prefix(2)
        try #require(sessions.count == 2)
        let titles = sessions.map(\.displayTitle)
        form.pick(sessions[0].scopedID)
        #expect(form.name == titles[0] && form.writtenName.isEmpty)
        form.pick(sessions[1].scopedID)
        #expect(form.name == titles[1] && titles[0] != titles[1])
        form.name += "!"
        form.pick(sessions[0].scopedID)
        #expect(form.name == titles[1] + "!" && form.writtenName == form.name)
        form.name = ""
        form.pick(sessions[1].scopedID)
        #expect(form.name == titles[1] && form.writtenName.isEmpty)
        form.pickNew()
        #expect(form.picked == nil && form.name.isEmpty, "Back to a new session, without the title")
    }

    /// The name of a page left with something written is there again, and gives way to a session's title and back.
    @Test func theNameLeftIsThereAgain() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator, left: "Billing")
        #expect(form.name == "Billing" && form.givenName == "Billing")
        form.pick(h.detail.scopedID)
        #expect(form.name == form.defaultName && form.name != "Billing")
        form.pickNew()
        #expect(form.name == "Billing")
        form.name = " Bills "
        form.pick(h.detail.scopedID)
        form.pickNew()
        #expect(form.givenName == "Bills", "A name that was written stays")
    }

    /// The rows keep the order they had as the sheet came up while the sessions go on working; one started since is last.
    @Test func noRowMovesWhileChoosing() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator)
        let before = form.existing.map(\.scopedID.sessionID)
        let last = try #require(before.last)
        try #require(before.count > 1)
        var sessions = h.server.fixture.sessions
        let index = try #require(sessions.firstIndex { $0.summary.id == last })
        sessions[index].summary.lastActivityAt = "2099-01-01T00:00:00.000Z"
        var started = sessions[index]
        started.summary.id = "started-since"
        h.domain.replaceSessions([started] + sessions, cursor: nil)
        #expect(form.existing.map(\.scopedID.sessionID) == before + ["started-since"])
        let next = TopicFormModel(coordinator: h.coordinator).existing.prefix(2).map(\.scopedID.sessionID)
        #expect(Set(next) == [last, "started-since"], "The next time the last active are first")
    }

    @Test func aRefusalKeepsTheFormAsItWas() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator, from: h.detail.scopedID)
        form.name = "Billing"
        await h.server.reject(CoveOps.topicCreate.name, name: "conflict")
        #expect(await form.create() == nil)
        #expect(form.failure != nil && !form.saving && form.name == "Billing" && h.domain.topicEntries.isEmpty)
        form.pick(h.detail.scopedID)
        #expect(form.failure == nil, "Another choice takes the reason away")
    }

    /// The first message starts the main session and makes the topic, in one request; left without a name the topic
    /// takes the first words of it.
    @Test(arguments: ["", " Billing "]) func theFirstMessageMakesTheTopic(name: String) async throws {
        let (h, _) = try await harness(withTopic: false)
        h.coordinator.appStore.activeSessionID = h.detail.scopedID
        let page = h.coordinator.newTopic()
        await page.loadModelMenu()
        page.topicName = name
        #expect(page.startsTopic && !page.canSend && !page.isUnderWay, "A topic starts with a message")
        page.draftText = "Export the bills, tests first"
        #expect(page.canSend && page.isUnderWay)
        #expect(page.settledTopicName == (name.isEmpty ? "Export the bills" : "Billing"))
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(
            CoveOps.topicStart.name,
            with: TopicStartResult(session: session, topic: topic("Billing", main: h.row.summary.id)))
        #expect(await page.create()?.sessionID == h.row.summary.id)
        let call = try #require(await sent(CoveOps.topicStart.name, h).first)
        #expect(call["topic_name"]?.stringValue == (name.isEmpty ? "Export the bills" : "Billing"))
        #expect(call["first_input"] != nil)
        #expect(await sent(CoveOps.sessionCreate.name, h).isEmpty)
        #expect(h.domain.topicEntries.map(\.main) == [h.detail.scopedID])
        #expect(!page.isUnderWay && page.topicName.isEmpty && page.startsTopic, "The next one starts empty")
    }

    @Test func aRefusedStartKeepsWhatWasWritten() async throws {
        let (h, _) = try await harness(withTopic: false)
        h.coordinator.appStore.activeSessionID = h.detail.scopedID
        let page = h.coordinator.newTopic()
        await page.loadModelMenu()
        page.topicName = "Billing"
        page.draftText = "Export the bills"
        await h.server.reject(CoveOps.topicStart.name, name: "agent_unavailable")
        #expect(await page.create() == nil)
        #expect(page.failure != nil && page.topicName == "Billing" && page.draftText == "Export the bills")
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

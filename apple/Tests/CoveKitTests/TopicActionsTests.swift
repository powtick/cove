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
    private func harness(withTopic: Bool = true, homes: Bool = false) async throws -> (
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

    private func sent(_ method: String, _ h: MenuHarness) async -> [JSONValue] { await h.server.calls[method] ?? [] }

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

extension TopicActionsTests {
    private func home(_ h: MenuHarness, repos: [TopicRepo] = []) -> SessionTopic {
        var result = topic("Billing", main: h.row.summary.id)
        result.home = .init(
            device: h.row.device, deviceName: "Device", ready: true, workspace: "private",
            path: "/topics/t1", files: "opaque")
        result.repos = repos
        h.domain.replaceTopics([result], cursor: nil)
        return result
    }

    private func project(_ id: String, note: String? = nil) -> TopicRepo {
        .init(
            device: "laptop", workspace: id, note: note, deviceName: "Laptop", path: "/code/" + id,
            name: id, removed: false)
    }

    @Test func staleNoteReplaysOnlyThatNoteOnTheHubsList() async throws {
        let (h, entry) = try await harness(homes: true)
        let a = project("one")
        let b = project("two")
        let c = project("three", note: "Their note")
        var fresh = home(h, repos: [a, b])
        let model = TopicRepositories(coordinator: h.coordinator, topic: try #require(entry?.id))
        fresh.version = 2
        fresh.name = "Renamed"
        fresh.repos = [c, a]
        let method = CoveOps.topicRepos.name
        try await h.server.reject(method, with: .init(name: "conflict", current: try JSONValue(encoding: fresh)))
        fresh.version = 3
        fresh.repos?[1].note = "My note"
        try await h.server.reply(method, with: TopicCreateResult(topic: fresh))
        #expect(await model.change(.note(a, " My note ")))
        let calls = try await sent(method, h).map { try $0.decode(as: TopicReposParams.self) }
        var edited = a.input
        edited.note = "My note"
        #expect(
            calls == [
                .init(topic: "t1", version: 1, repos: [edited, b.input]),
                .init(topic: "t1", version: 2, repos: [c.input, edited]),
            ])
        #expect(model.rows == fresh.repos && model.topic?.name == "Renamed")
        #expect(model.failure == nil && !model.saving)
    }

    @Test func aConcurrentRemovalIsNotUndoneByAnEdit() async throws {
        let (h, entry) = try await harness(homes: true)
        let row = project("one")
        let other = project("two", note: "Keep")
        var fresh = home(h, repos: [row])
        fresh.version += 1
        fresh.repos = [other]
        let model = TopicRepositories(coordinator: h.coordinator, topic: try #require(entry?.id))
        let method = CoveOps.topicRepos.name
        try await h.server.reject(method, with: .init(name: "conflict", current: try JSONValue(encoding: fresh)))
        #expect(await model.change(.note(row, "Updated")))
        #expect(await model.change(.add(project("two"))))
        #expect(await model.change(.remove(row)))
        #expect(await sent(method, h).count == 1)
        #expect(model.rows == [other])
    }

    @Test func creatingWithEitherMainCarriesTheSelection() async throws {
        let (h, _) = try await harness(homes: true)
        let made = home(h)
        let form = TopicFormModel(coordinator: h.coordinator)
        let row = project("one")
        #expect(form.repositories.available)
        #expect(await form.repositories.change(.add(row)))
        let page = h.coordinator.newTopic()
        form.start(page)
        #expect(page.usesTopicHome && page.target?.place == .topicHome && page.placeName == nil)
        h.domain.replaceWorkspaces([], cursor: nil)
        await page.loadModelMenu()
        page.draftText = "Draft"
        #expect(page.canSend && page.unavailableReason == nil)
        await h.server.reject(CoveOps.topicStart.name, name: "capability_missing")
        #expect(await page.create() == nil)
        let start = try #require(await sent(CoveOps.topicStart.name, h).first)
        #expect(start["place"] == nil)
        #expect(try start["repos"]?.decode(as: [TopicRepoInput].self) == [row.input])
        #expect(page.failure?.action == .updateNode(page.device?.deviceName ?? "") && page.draftText == "Draft")
        let reopened = TopicFormModel(coordinator: h.coordinator, draft: page)
        reopened.pick(h.detail.scopedID)
        #expect(reopened.repositories.rows == [row])
        try await h.server.reply(CoveOps.topicCreate.name, with: TopicCreateResult(topic: made))
        #expect(await reopened.create() == h.detail.scopedID)
        let create = try #require(await sent(CoveOps.topicCreate.name, h).first)
        #expect(try create["repos"]?.decode(as: [TopicRepoInput].self) == [row.input])
        #expect(await sent(CoveOps.topicRepos.name, h).isEmpty)
    }

    @Test func eachDomainKeepsItsOwnChoices() async throws {
        let (h, _) = try await harness(homes: true)
        let billing = home(h)
        let second = DomainModel(
            record: .init(id: "other", name: "Other", addresses: [], fingerprint: h.domain.record.fingerprint),
            now: h.domain.now)
        second.apply(.connected(try #require(h.domain.hello)))
        second.replaceTopics([billing], cursor: nil)
        h.coordinator.appStore.upsert(second)
        let form = TopicFormModel(coordinator: h.coordinator)
        #expect(form.repositoryDomains.count == 2)
        #expect(await form.repositories.change(.add(project("one"))))
        form.chooseRepositoryDomain(second.id)
        #expect(form.repositories.rows.isEmpty)
        #expect(await form.repositories.change(.add(project("two"))))
        form.pick(h.detail.scopedID)
        #expect(form.repositoryDomains.isEmpty && form.repositories.rows == [project("one")])
        form.pickNew()
        form.name = "Release"
        let page = h.coordinator.newTopic()
        form.start(page)
        #expect(
            page.domainID == second.id && page.settledPurpose == .topic(name: "Release", repos: [project("two").input]))
        page.chooseDomain(h.domain.id)
        #expect(TopicFormModel(coordinator: h.coordinator, draft: page).repositories.rows == [project("one")])
    }

    @Test func importIsImmediateAndOutlivesCancellation() async throws {
        let (h, _) = try await harness(homes: true)
        _ = home(h)
        let model = TopicFormModel(coordinator: h.coordinator).repositories
        let picker = try #require(model.importer(on: h.row.device))
        let device = try #require(picker.device)
        let project = CoveWorkspace(
            id: "imported", device: device.deviceID, kind: .dir, name: "second",
            path: "/other/second", worktrees: [])
        try await h.server.reply(CoveOps.repoAdd.name, with: RepoAddResult(workspace: project))
        try await h.server.reply(
            CoveOps.worktreeList.name,
            with: WorktreeListResult(
                items: Array(h.domain.workspaces.values) + [project], cursor: Cursor(epoch: 1, seq: 10)))
        var chosen: TopicRepo?
        let failure = await picker.importProject(path: project.path) { chosen = TopicRepo(project: $0, on: device) }
        #expect(failure == nil)
        let row = try #require(chosen)
        #expect(await model.change(.add(row)))
        #expect(model.rows.map(\.workspace) == [project.id])
        #expect(
            await sent(CoveOps.repoAdd.name, h) == [
                .object(["device": .string(device.deviceID), "path": .string(project.path)])
            ])
        let fresh = TopicFormModel(coordinator: h.coordinator)
        #expect(fresh.repositories.rows.isEmpty)
        #expect(fresh.repositories.world?.project(project.id)?.path == project.path)
        #expect(await sent(CoveOps.topicCreate.name, h).isEmpty)
        #expect(await sent(CoveOps.topicStart.name, h).isEmpty)
        h.domain.replaceDevices([], cursor: nil)
        #expect(model.importer(on: device.deviceID) == nil)
    }

    @Test func theFirstTopicUsesTheLimitAdvertisedByHello() async throws {
        let (h, _) = try await harness(withTopic: false)
        let form = TopicFormModel(coordinator: h.coordinator)
        let page = h.coordinator.newTopic()
        #expect(!form.repositories.available && !page.usesTopicHome)
        var hello = try #require(h.domain.hello)
        hello.constants.topicReposMax = 1
        hello.constants.topicRepoNoteMaxChars = 2
        h.domain.apply(.connected(hello))
        #expect(form.repositories.available && !form.repositories.full)
        #expect(form.repositories.fitsNote("  🏠 ") && !form.repositories.fitsNote("🏠x"))
        #expect(await form.repositories.change(.add(project("first"))))
        #expect(form.repositories.full)
        form.start(page)
        #expect(page.target?.place == .topicHome)
        await page.loadModelMenu()
        page.draftText = "First"
        await h.server.reject(CoveOps.topicStart.name, name: "capability_missing")
        #expect(await page.create() == nil)
        let call = try #require(await sent(CoveOps.topicStart.name, h).first)
        #expect(call["place"] == nil && call["repos"] != nil)
    }

    @Test func aHubWithoutHomeFieldsKeepsThePlace() async throws {
        let (h, entry) = try await harness()
        let old = try #require(entry)
        #expect(old.repos == nil && old.home == nil)
        let form = TopicFormModel(coordinator: h.coordinator, from: h.detail.scopedID)
        #expect(!form.repositories.available)
        await h.server.reject(CoveOps.topicCreate.name, name: "conflict")
        #expect(await form.create() == nil)
        let create = try #require(await sent(CoveOps.topicCreate.name, h).first)
        #expect(create["repos"] == nil)
        for page in [h.coordinator.newTopic(), h.coordinator.replacement(for: old)] {
            await page.loadModelMenu()
            page.draftText = "First"
            #expect(!page.usesTopicHome && page.placeName != nil)
            let method = page.startsTopic ? CoveOps.topicStart.name : CoveOps.topicReplace.name
            await h.server.reject(method, name: "agent_unavailable")
            #expect(await page.create() == nil)
            let call = try #require(await sent(method, h).first)
            #expect(call["place"] != nil && call["repos"] == nil)
        }
    }

    @Test func theHomeFollowsItsNameWithoutBecomingAProject() async throws {
        let (h, _) = try await harness(homes: true)
        var billing = home(h)
        var main = h.row
        main.topic = billing.id
        main.homeTopic = billing.id
        main.summary.workspace?.id = "private"
        main.worktree = .init(id: "private", path: "/topics/t1", branch: "main")
        let workspace = CoveWorkspace(
            id: "private", device: main.device, homeTopic: billing.id,
            kind: .git, name: "t1", path: "/topics/t1", worktrees: [])
        h.domain.replaceWorkspaces([workspace], cursor: nil)
        h.domain.replaceSessions([main], cursor: nil)
        #expect(NewSessionWorld(domain: h.domain).projects.isEmpty)
        #expect(h.domain.projectHeaders.isEmpty && h.domain.worktreeListEntries.isEmpty)
        #expect(h.domain.sessionListEntries.first?.repoName == "Billing")
        billing.version += 1
        billing.name = "Invoices"
        h.domain.accept(billing)
        #expect(h.domain.sessionListEntries.first?.repoName == "Invoices")
        #expect(h.domain.sessionListEntries.first?.branch == "")
        #expect(h.detail.header.repoName == "Invoices" && h.detail.header.branch.isEmpty)
        #expect(SessionDirectory(session: h.detail, path: "/topics/t1").title == "Invoices")
        let list = h.coordinator.appStore.navigation(layout: .init())
        #expect(list.choices.isEmpty && list.devices.flatMap(\.repos).isEmpty)
        #expect(list.topics.map(\.place.entry.scopedID) == [h.detail.scopedID])
        let search = h.coordinator.appStore.navigation(layout: .init(), query: "Invoices")
        #expect(search.topics.count == 1 && search.choices.isEmpty)
    }

    @Test func filesAddressTheHomeEvenWhenTheMainSessionIsElsewhere() async throws {
        let (h, entry) = try await harness(homes: true)
        var billing = home(h)
        let model = TopicRepositories(coordinator: h.coordinator, topic: try #require(entry?.id))
        let folder = try #require(model.files())
        #expect(folder.title == "Billing" && folder.session.fileRoot == "/topics/t1")
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: []))
        await folder.reload()
        let reads = await sent(CoveOps.fsList.name, h)
        #expect(reads.count == 1 && reads.first?["session"]?.stringValue == "opaque")
        #expect(reads.first?["path"]?.stringValue == "/topics/t1")
        billing.home?.ready = false
        h.domain.accept(billing)
        #expect(model.files() == nil && !folder.session.filesOnline)
    }

    @Test func moveChecksTheSourceAndKeepsTheDraftWhenTheCopyFails() async throws {
        let (h, _) = try await harness(homes: true)
        let current = home(h)
        let page = h.coordinator.replacement(for: try #require(h.domain.topicEntries.first))
        let destination = try #require(
            page.world?.devices.first { $0.deviceID != h.row.device && $0.online && !$0.agents.isEmpty })
        page.chooseDevice(destination.deviceID)
        await page.loadModelMenu()
        let draft = page.draftText
        var devices = h.server.fixture.devices
        let index = try #require(devices.firstIndex { $0.id == h.row.device })
        devices[index].node?.online = false
        h.domain.replaceDevices(devices, cursor: nil)
        #expect(page.unavailableReason == .homeAway && !page.canSend)
        #expect(await page.create() == nil)
        let method = CoveOps.topicReplace.name
        #expect(await sent(method, h).isEmpty)
        h.domain.replaceDevices(h.server.fixture.devices, cursor: nil)
        #expect(page.canSend)
        await h.server.reject(method, name: "topic_home_failed", reason: "source_changed")
        #expect(await page.create() == nil)
        let call = try #require(await sent(method, h).first)
        #expect(call["device"]?.stringValue == destination.deviceID && call["place"] == nil)
        let failure = try #require(page.failure)
        #expect(!failure.sentence.contains("source_changed") && failure.details.contains("source_changed"))
        #expect(failure.action == .prepareHome("source_changed") && page.draftText == draft)
        #expect(h.domain.topics[current.id] == current && h.domain.copyObservers.isEmpty)
    }

    @Test func progressBelongsOnlyToTheRequestBeingCopied() async throws {
        let (h, _) = try await harness()
        var received: [Int?] = []
        h.domain.copyObservers["this"] = { received.append($0?.bytes) }
        let progress = CoveNotifications.sessionLaunchProgress.name
        for id in ["another", "this"] {
            let step = SessionLaunchProgress.creatingSession(
                .init(requestID: id, copy: .init(bytes: 123, totalBytes: 456)))
            h.domain.apply(.extensionNotification(method: progress, params: try JSONValue(encoding: step)))
        }
        let done = SessionLaunchProgress.startingAgent(.init(requestID: "this", agent: "agent"))
        h.domain.apply(.extensionNotification(method: progress, params: try JSONValue(encoding: done)))
        #expect(received == [123, nil])
    }
}

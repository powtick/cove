import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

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

    @Test func aSecondConflictLeavesTheLatestListAndExplainsTheFailure() async throws {
        let (h, entry) = try await harness(homes: true)
        let row = project("one")
        var fresh = home(h, repos: [row])
        let model = TopicRepositories(coordinator: h.coordinator, topic: try #require(entry?.id))
        let method = CoveOps.topicRepos.name
        for version in [2, 3] {
            fresh.version = version
            fresh.repos = [project("one", note: "Version \(version)")]
            try await h.server.reject(method, with: .init(name: "conflict", current: try JSONValue(encoding: fresh)))
        }
        await h.server.pauseReply(to: method)
        let saving = Task { await model.change(.note(row, "My note")) }
        while await sent(method, h).isEmpty {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(model.saving)
        #expect(await !model.change(.remove(row)))
        await h.server.releaseReply()
        #expect(await !saving.value)
        #expect(await sent(method, h).count == 2)
        #expect(!model.saving && model.rows == fresh.repos && model.topic?.version == 3)
        let failure = try #require(model.failure)
        #expect(failure.reason == .changedElsewhere && failure.sentence.contains("changed elsewhere"))
    }

    @Test func repositoriesWithTheSameNameAndWorkspaceOnDifferentDevicesStayDistinct() async throws {
        let (h, entry) = try await harness(homes: true)
        let first = project("code")
        var second = first
        second.device = "desktop"
        #expect(first.rowID != second.rowID)
        let rows = TopicRepoChange.add(second).applied(to: [first])
        #expect(TopicRepoChange.remove(first).applied(to: rows) == [second])
        let model = TopicRepositories(coordinator: h.coordinator, topic: try #require(entry?.id))
        h.domain.replaceTopics([], cursor: nil)
        #expect(await !model.change(.add(second)))
        #expect(model.failure?.reason == .changedElsewhere)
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
            page.domainID == second.id && page.settledPurpose == .topic(name: "Release")
                && page.settledRepos == [project("two").input])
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
        main.homeName = "Last known name"
        main.summary.workspace?.id = "private"
        main.worktree = .init(id: "private", path: "/topics/t1", branch: "main")
        let workspace = CoveWorkspace(
            id: "private", device: main.device, homeName: "Workspace name", homeTopic: billing.id,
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
        #expect(search.topics.isEmpty && search.choices.isEmpty)
        #expect(search.devices.flatMap(\.repos).flatMap(\.sessions).map(\.scopedID) == [h.detail.scopedID])
        h.domain.replaceTopics([], cursor: nil)
        main.topic = nil
        h.domain.replaceSessions([main], cursor: nil)
        let dissolved = h.coordinator.appStore.navigation(layout: .init())
        #expect(dissolved.devices.flatMap(\.repos).map(\.group.repoName) == ["Last known name"])
        #expect(dissolved.choices.isEmpty && dissolved.topics.isEmpty)
        #expect(h.detail.header.repoName == "Last known name")
        #expect(SessionDirectory(session: h.detail, path: "/topics/t1").title == "Last known name")
        main.homeName = nil
        h.domain.replaceSessions([main], cursor: nil)
        #expect(h.detail.header.repoName == "Workspace name")
    }

    @Test func anUnassignedSessionKeepsItsHomeAfterTheDevicesProjects() async throws {
        let (h, _) = try await harness(homes: true)
        let billing = home(h)
        var loose = h.row
        loose.topic = nil
        loose.homeTopic = billing.id
        loose.summary.workspace?.id = "private"
        loose.worktree = .init(id: "private", path: "/topics/t1", branch: "main")
        var main = loose
        main.summary.id = "main"
        main.topic = billing.id
        var other = h.row
        other.summary.id = "elsewhere"
        other.topic = billing.id
        h.domain.replaceSessions([loose, main, other], cursor: nil)
        let store = h.coordinator.appStore
        let key = try #require(h.domain.sessionListEntries.first(where: \.isTopicHome)?.repositoryID)
        let layout = NavigationLayout(pins: [key])
        let nav = store.navigation(layout: layout, only: key)
        let device = try #require(nav.devices.first { $0.deviceID == loose.device })
        #expect(nav.only == nil && nav.pinned.isEmpty && !device.order.contains(key))
        #expect(!nav.choices.contains { $0.id == key })
        #expect(device.repos.last?.group.repoName == "Billing")
        #expect(device.repos.last?.sessions.map(\.scopedID) == [h.detail.scopedID])
        let rows = NavigationRow.rows(nav)
        let row = try #require(rows.first { $0.id == "g:\(key)" })
        #expect(row.place(in: nav, layout: layout, rows: rows) == nil)
        #expect(nav.topics.count == 2)
        #expect(nav.rowsAbove(h.detail.scopedID)?.contains("g:\(key)") == true)
        let found = store.navigation(layout: layout, query: device.name)
        #expect(found.topics.isEmpty && found.sent.isEmpty)
        let repos = try #require(found.devices.first { $0.id == device.id }?.repos)
        #expect(repos.last?.id == key && repos.last?.sessions.count == 2)
        #expect(repos.flatMap(\.sessions).count == 3)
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
        #expect(model.files() == nil && !folder.session.filesOnline && folder.session.fileRoot == nil)
        let page = h.coordinator.replacement(for: try #require(h.domain.topicEntries.first))
        let other = try #require(page.world?.devices.first { $0.deviceID != h.row.device && $0.online })
        page.chooseDevice(other.deviceID)
        #expect(page.usesTopicHome && !page.movesHome && !page.homeAway)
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
        #expect(failure.action == .homeFailure(code: .sourceChanged) && page.draftText == draft)
        #expect(h.domain.topics[current.id] == current && h.domain.copyObservers.isEmpty)
    }

    @Test func copyingReportsProgressOnlyUntilTheMoveFinishes() async throws {
        let (h, _) = try await harness(homes: true)
        _ = home(h)
        let page = h.coordinator.replacement(for: try #require(h.domain.topicEntries.first))
        let other = try #require(
            page.world?.devices.first {
                $0.deviceID != h.row.device && $0.online && !$0.agents.isEmpty
            })
        page.chooseDevice(other.deviceID)
        await page.loadModelMenu()
        try #require(page.canSend)
        let method = CoveOps.topicReplace.name
        await h.server.pauseReply(to: method)
        await h.server.reject(method, name: "topic_home_failed", reason: "missing_home")
        let move = Task { await page.create() }
        while await sent(method, h).isEmpty {
            try Task.checkCancellation()
            await Task.yield()
        }
        let call = try #require(await sent(method, h).first)
        let id = try #require(call["request_id"]?.stringValue)
        #expect(page.homeCopy?.bytes == 0 && h.domain.copyObservers[id] != nil)
        let progress = SessionLaunchProgress.creatingSession(
            .init(requestID: id, copy: .init(bytes: 128, totalBytes: 512)))
        h.domain.apply(
            .extensionNotification(
                method: CoveNotifications.sessionLaunchProgress.name, params: try JSONValue(encoding: progress)))
        #expect(page.homeCopy?.bytes == 128 && page.homeCopy?.totalBytes == 512)
        await h.server.releaseReply()
        #expect(await move.value == nil)
        #expect(page.homeCopy == nil && h.domain.copyObservers.isEmpty)
        #expect(page.failure?.sentence.contains("folder not found") == true)
    }

    @Test(arguments: TopicHomeReason.allCases)
    func everyHomeFailureHasAnExplanation(_ code: TopicHomeReason) throws {
        let rpc = CoveRPCError(
            code: -32004, message: "private",
            data: .init(name: "topic_home_failed", reason: code.rawValue))
        let problem = try #require(SessionFailure.home(rpc, domain: nil, device: "mac"))
        #expect(problem.action == .homeFailure(code: code))
        #expect(problem.sentence.hasPrefix("Couldn’t prepare the main repository: "))
        #expect(!problem.sentence.contains(code.rawValue) && !problem.sentence.contains("private"))
        #expect(problem.details.contains(code.rawValue))
    }

    @Test func unknownAndOfflineDevicesGiveDifferentReasons() {
        func refusal(_ name: String) -> CoveCallError {
            .rpc(.init(code: -32004, message: name, data: .init(name: name)))
        }
        let missing = refusal("not_found")
        #expect(SessionFailure.home(missing, domain: nil, device: "mac") == nil)
        #expect(SessionFailure.creating(error: missing, machine: "Mac").failure.reason == .gone)
        let offline = SessionFailure.home(refusal("host_unreachable"), domain: nil, device: "Mac")
        #expect(offline?.reason == .deviceOffline(machine: "Mac"))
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

import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Environment picker", .timeLimit(.minutes(1)))
@MainActor
struct EnvironmentSheetTests {
    @Test func homeKeepsTheLastViewedCheckoutButOnlyTheSessionEntryTakesItsAgent() async throws {
        let h = try await MenuHarness.connected()
        let source = try #require(
            h.domain.sessionListEntries.first { row in
                row.worktreeID != nil && row.agent == "claude-code" && row.archivedAt == nil
            })
        let worktree = try #require(source.worktreeID)
        let model = h.coordinator.newSession
        await h.coordinator.rememberLastAgent("codex")
        h.coordinator.appStore.activeSessionID = source.scopedID
        h.coordinator.appStore.activeSessionID = nil
        model.open(from: .home)
        #expect(model.target?.place == .checkout(projectID: source.workspaceID, worktreeID: worktree))
        #expect(model.agent?.id == "codex")
        model.draftText = "still here"
        model.open(from: .session(source.scopedID))
        #expect(model.agent?.id == source.agent)
        #expect(model.target?.place == .checkout(projectID: source.workspaceID, worktreeID: worktree))
        #expect(model.draftText == "still here")
    }

    @Test func disconnectsKeepTheDraftAndRecoverWithFreshDeviceAndProjectData() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(
            from: .branch(
                domainID: h.domain.id, deviceID: NewSessionModelTests.mini,
                workspaceID: NewSessionModelTests.harbor, worktreeID: nil))
        model.chooseAgent("codex")
        let mode = try #require(model.config.mode)
        let target = try #require(model.target)
        let online = Array(h.domain.devices.values)
        var offline = online
        let index = try #require(offline.firstIndex { $0.id == target.deviceID })
        let machine = offline[index].name
        model.draftText = "in progress"
        model.attachments = [h.photo]
        #expect(model.canSend)
        offline[index].node?.online = false
        h.domain.replaceDevices(offline, cursor: nil)
        #expect(model.target == target)
        #expect(!model.canSend && model.visibleComposerBlock == nil)
        let notice = try #require(model.composerNotice)
        await model.noticeGate.wait(for: notice, now: { notice.showsAt }, current: { nil })
        #expect(model.visibleComposerBlock == nil)
        await model.noticeGate.wait(for: notice, now: { notice.showsAt }, current: { model.composerNotice })
        #expect(model.visibleComposerBlock == .deviceOffline(machine: machine))
        #expect(await model.create() == nil)
        #expect(await h.server.sessionCreateCallCount == 0)
        h.domain.apply(.stateChanged(.disconnected))
        #expect(model.composerNotice?.block == .hubUnreachable)
        h.domain.replaceDevices(online, cursor: nil)
        #expect(!model.canSend)
        h.domain.apply(.stateChanged(.connected))
        #expect(model.visibleComposerBlock == nil && model.canSend)
        #expect(model.draftText == "in progress")
        #expect(model.attachments == [h.photo])
        let projectID = try #require(target.place.projectID)
        var workspace = try #require(h.domain.workspaces[projectID])
        workspace.name = "renamed"
        workspace.repo?.name = workspace.name
        h.domain.upsertWorkspace(workspace)
        #expect(model.label?.project == "renamed")
        let original = Array(h.domain.hosts.values)
        h.domain.replaceHosts([])
        #expect(model.config.mode == nil)
        h.domain.replaceHosts(original)
        #expect(model.config.mode == mode)
    }

    @Test func branchPagesKeepServerOrderAndResolveOccupantsByID() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .home)
        let project = try #require(model.world?.projects.first { $0.mainCheckout != nil })
        let main = try #require(project.mainCheckout)
        try await h.server.reply(
            CoveOps.repoBranches.name,
            with: RepoBranchesResult(
                items: [.init(name: "main", worktree: main.id)], next: "second"))
        try await h.server.reply(
            CoveOps.repoBranches.name,
            with: RepoBranchesResult(
                items: [.init(name: "origin/qa", remote: "origin"), .init(name: "feature")]))
        let branches = try await model.branches(of: project)
        #expect(branches.local.map(\.name) == ["main", "feature"])
        #expect(branches.local.first?.checkedOutIn == main.name)
        #expect(branches.remote.map(\.name) == ["origin/qa"])
        let calls = await h.server.calls[CoveOps.repoBranches.name]
        #expect(
            calls == [
                .object(["workspace": .string(project.id)]),
                .object(["workspace": .string(project.id), "after": .string("second")]),
            ])
    }

    @Test(arguments: ["folder", "git", "new"])
    func importsWithOneRequestAndSelectsByTheReturnedID(kind: String) async throws {
        let git = kind == "git"
        let create = kind == "new"
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .home)
        model.draftText = "work here"
        let device = try #require(model.target?.deviceID)
        let path = "/other/harbor"
        var imported = CoveWorkspace(
            id: "second", device: device, kind: git ? .git : .dir, name: "harbor", path: path, worktrees: [])
        if git {
            imported.worktrees = [
                Worktree(id: "wt-imported", name: "harbor", path: path, branch: "main", main: true, liveSessions: 0)
            ]
        }
        try await h.server.reply(CoveOps.repoAdd.name, with: RepoAddResult(workspace: imported))
        try await h.server.reply(
            CoveOps.worktreeList.name,
            with: WorktreeListResult(
                items: Array(h.domain.workspaces.values) + [imported], cursor: Cursor(epoch: 1, seq: 10)))
        #expect(await model.importProject(path: path, create: create) == nil)
        let expected: NewSessionPlace =
            git ? .checkout(projectID: "second", worktreeID: "wt-imported") : .directory(projectID: "second")
        #expect(model.target?.place == expected)
        #expect(model.placeName?.path == path)
        #expect(model.draftText == "work here")
        let calls = await h.server.calls[CoveOps.repoAdd.name]
        var parameters: [String: JSONValue] = ["device": .string(device), "path": .string(path)]
        if create { parameters["create"] = .bool(true) }
        #expect(calls == [.object(parameters)])
        #expect(await h.server.sessionCreateCallCount == 0)
    }

    @Test func aTypedFolderGoesUpToItsOwnParentAndNewProjectsHaveOneName() {
        let home = ImportFolderPage(path: "/home/me", imported: false, folders: [], next: nil)
        var browser = ImportFolderBrowser()
        browser.receive(home)
        browser.enter(.init(name: "old", path: "/home/me/old", isGitRepo: false))
        let page = ImportFolderPage(path: "/src/projects", imported: false, folders: [], next: nil)
        browser.open(page)
        #expect(browser.page == page)
        #expect(page.projectPath(named: " My files ") == "/src/projects/My files")
        for bad in ["", " ", ".", "..", "a/b", "a\\b"] { #expect(page.projectPath(named: bad) == nil) }
        let up = browser.goUp()
        #expect(up && browser.path == "/src")
        browser.open(.init(path: "/home/me/code", imported: false, folders: [], next: nil))
        _ = browser.goUp()
        #expect(browser.location == .home)
        browser.receive(home)
        let pastHome = browser.goUp()
        #expect(!pastHome)
    }

    @Test func aTypedWindowsPathKeepsTheOriginalDriveList() {
        let drive = DirectoryEntryItem(name: #"D:\"#, path: #"D:\"#, isGitRepo: false)
        var browser = ImportFolderBrowser()
        browser.receive(
            .init(path: #"C:\Users\me"#, platform: .windows, imported: false, folders: [], next: nil, drives: [drive]))
        let page = ImportFolderPage(path: #"D:\src"#, platform: .windows, imported: false, folders: [], next: nil)
        browser.open(page)
        #expect(page.projectPath(named: "app") == #"D:\src\app"#)
        #expect(page.projectPath(named: "aux") == nil)
        _ = browser.goUp()
        #expect(browser.path == drive.path)
        browser.receive(.init(path: drive.path, platform: .windows, imported: false, folders: [], next: nil))
        _ = browser.goUp()
        #expect(browser.location == .thisPC && browser.rows == [drive])
    }

    @Test func leavingBeforeImportBeginsDoesNotRegisterAFolder() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .home)
        let original = model.target
        let request = Task { @MainActor in await model.importProject(path: "/cancelled") }
        request.cancel()
        _ = await request.value
        let calls = await h.server.calls[CoveOps.repoAdd.name]
        #expect(calls == nil)
        #expect(model.target == original)
    }

    @Test func agentPickerOrderSurvivesReversedNodeReports() throws {
        let fixture = try MockHubFixture.loadDefault()
        let host = try #require(fixture.hosts.first)
        var device = try #require(fixture.devices.first { $0.node?.hostID == host.host.id })
        let agents = try #require(device.node?.agents)
        let expected = agents.map(\.agent)
        device.node?.agents = agents.reversed()
        let domain = DomainModel(record: try fixture.makeDomainRecord(), now: { Date(timeIntervalSince1970: 42) })
        domain.replaceDevices([device], cursor: nil)

        for hosts in [[], [host]] {
            domain.replaceHosts(hosts)
            let option = try #require(NewSessionWorld(domain: domain).device(device.id))
            #expect(option.agents.map(\.id) == expected)
            #expect(NewSessionRules.deviceAgent(on: option)?.id == expected.first)
            let reported = try #require(option.agents.first { $0.id == "codex" })
            let config = ComposerConfig(launch: reported.launchConfig, selections: [:])
            #expect(config.reportedModel == nil)
        }
    }
}

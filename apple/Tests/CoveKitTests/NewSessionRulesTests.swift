import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// The new-session page's choices (`design/components.md` §11), as pure functions over one domain.
@Suite("New session rules")
struct NewSessionRulesTests {
    // MARK: Fixtures

    static func checkout(_ id: String, _ name: String, branch: String?, main: Bool = false, running: Bool = false)
        -> NewSessionCheckout
    {
        NewSessionCheckout(id: id, name: name, branch: branch, path: "/w/\(name)", isMain: main, running: running)
    }

    static let harbor = NewSessionProject(
        id: "ws-harbor",
        deviceID: "mini",
        name: "harbor",
        path: "/src/harbor",
        isGit: true,
        worktreesDir: "/wt/harbor",
        checkouts: [
            checkout("wt-retry", "fix-retry", branch: "fix/retry", running: true),
            checkout("wt-main", "harbor", branch: "main", main: true),
        ]
    )
    static let notes = NewSessionProject(
        id: "ws-notes", deviceID: "mini", name: "notes", path: "/src/notes", isGit: false, worktreesDir: nil,
        checkouts: [])
    static let lantern = NewSessionProject(
        id: "ws-lantern", deviceID: "mbp", name: "lantern", path: "/src/lantern", isGit: true,
        worktreesDir: "/wt/lantern", checkouts: [checkout("wt-lantern", "lantern", branch: "trunk", main: true)])

    static func agent(_ id: String, installed: Bool = true, terminal: Bool = false, config: [SessionConfigOption] = [])
        -> NewSessionAgentOption
    {
        NewSessionAgentOption(
            id: id, name: id.uppercased(), isTerminalOnly: terminal, installed: installed, launchConfig: config)
    }

    static func device(_ id: String, _ name: String, online: Bool = true, agents: [NewSessionAgentOption])
        -> NewSessionDeviceOption
    {
        NewSessionDeviceOption(
            domainID: "d1", deviceID: id, deviceName: name, online: online, agents: agents)
    }

    static func world(
        devices: [NewSessionDeviceOption]? = nil,
        projects: [NewSessionProject] = [harbor, notes, lantern],
        loaded: Bool = true
    ) -> NewSessionWorld {
        NewSessionWorld(
            domainID: "d1",
            devices: devices ?? [
                device("mbp", "MacBook Pro", agents: [agent("codex"), agent("claude-code")]),
                device("mini", "Mac mini", agents: [agent("shell", terminal: true), agent("claude-code")]),
                device("empty", "build-01", agents: [agent("claude-code", installed: false), agent("codex")]),
            ],
            projects: projects,
            projectsLoaded: loaded
        )
    }

    // MARK: Targets

    @Test func aDeviceStartsAtItsFirstProjectsMainCheckoutInTheHubsOrder() {
        let world = Self.world()
        #expect(
            NewSessionRules.deviceTarget(world, deviceID: "mini").place
                == .checkout(projectID: "ws-harbor", worktreeID: "wt-main"))
        #expect(NewSessionRules.deviceTarget(world, deviceID: "empty").place == .nowhere)

        let reordered = Self.world(projects: [Self.notes, Self.harbor])
        #expect(NewSessionRules.deviceTarget(reordered, deviceID: "mini").place == .directory(projectID: "ws-notes"))
    }

    @Test func aBranchRowStartsAtItsWorktreeAndFallsBackWhenTheHubNoLongerListsIt() {
        let world = Self.world()
        let fromRow = NewSessionRules.startTarget(
            world, entry: .branch(domainID: "d1", deviceID: "mini", workspaceID: "ws-harbor", worktreeID: "wt-retry"),
            source: nil)
        #expect(fromRow?.place == .checkout(projectID: "ws-harbor", worktreeID: "wt-retry"))

        let goneWorktree = NewSessionRules.target(
            world, deviceID: "mini", workspaceID: "ws-harbor", worktreeID: "wt-gone")
        #expect(goneWorktree.place == .checkout(projectID: "ws-harbor", worktreeID: "wt-main"))

        let goneProject = NewSessionRules.target(world, deviceID: "mbp", workspaceID: "ws-gone", worktreeID: nil)
        #expect(goneProject.place == .checkout(projectID: "ws-lantern", worktreeID: "wt-lantern"))
    }

    @Test func homeStartsAtTheSourceSessionEvenWhenItsDeviceIsOffline() {
        let world = Self.world(devices: [
            Self.device("mini", "Mac mini", online: false, agents: []),
            Self.device("mbp", "MacBook Pro", agents: []),
        ])
        let source = NewSessionSource(
            domainID: "d1", deviceID: "mini", workspaceID: "ws-harbor", worktreeID: "wt-retry", agent: "codex")
        let start = NewSessionRules.startTarget(world, entry: .home, source: source)
        #expect(start?.deviceID == "mini")
        #expect(start?.place == .checkout(projectID: "ws-harbor", worktreeID: "wt-retry"))

        let noSession = NewSessionRules.startTarget(world, entry: .home, source: nil)
        #expect(noSession?.deviceID == "mbp")
        #expect(NewSessionRules.startTarget(Self.world(devices: []), entry: .home, source: nil) == nil)
    }

    @Test func aSourceWithoutAWorkspaceStartsOnItsOwnDevice() {
        let world = Self.world()
        let source = NewSessionSource(
            domainID: "d1", deviceID: "mbp", workspaceID: nil, worktreeID: nil, agent: "codex")
        #expect(
            NewSessionRules.startTarget(world, entry: .home, source: source)
                == NewSessionRules.deviceTarget(world, deviceID: "mbp"))
        #expect(world.machineName(for: "missing") == "missing")
    }

    // MARK: Agents

    @Test func theSessionsAgentThenTheLastUsedThenTheFirstInstalledInPickerOrder() {
        let world = Self.world()
        let mbp = world.device("mbp")
        #expect(
            NewSessionRules.startAgent(on: mbp, sessionAgent: "claude-code", lastAgent: "codex")?.id == "claude-code")
        #expect(NewSessionRules.startAgent(on: mbp, sessionAgent: nil, lastAgent: "claude-code")?.id == "claude-code")
        #expect(NewSessionRules.startAgent(on: mbp, sessionAgent: nil, lastAgent: "codex")?.id == "codex")
        #expect(NewSessionRules.startAgent(on: mbp, sessionAgent: nil, lastAgent: nil)?.id == "claude-code")

        // A terminal session's agent is not one the phone starts: the last used one instead.
        let mini = world.device("mini")
        #expect(NewSessionRules.startAgent(on: mini, sessionAgent: "shell", lastAgent: nil)?.id == "claude-code")

        // The last used agent stays even where it is not installed; the reason line says so.
        let empty = world.device("empty")
        let kept = NewSessionRules.startAgent(on: empty, sessionAgent: nil, lastAgent: "claude-code")
        #expect(kept?.id == "claude-code")
        #expect(
            NewSessionRules.unavailableReason(
                world, target: NewSessionRules.deviceTarget(world, deviceID: "mbp"), agent: kept)
                == .notInstalled(machine: "MacBook Pro", agent: "CLAUDE-CODE"))
        #expect(NewSessionRules.deviceAgent(on: empty)?.id == "codex")
    }

    @Test func pickerListsOnlyInstalledChatAgentsInDisplayOrder() {
        let device = Self.device(
            "mini", "Mac",
            agents: [
                Self.agent("agy"), Self.agent("codex"), Self.agent("claude-code"), Self.agent("shell", terminal: true),
            ])
        #expect(NewSessionRules.pickerAgents(on: device).map(\.id) == ["claude-code", "codex", "agy"])
        #expect(NewSessionRules.pickerAgents(on: Self.world().device("empty")).map(\.id) == ["codex"])
    }

    @Test func theDeviceDefaultIncludesAgentsWithoutProviderFormsBeforeAdditionalAgents() {
        let extra = Self.agent("custom")
        let unavailable = Self.agent("claude-code", installed: false)
        let all = Self.device("mini", "Mac mini", agents: [extra, Self.agent("agy"), Self.agent("codex"), unavailable])
        #expect(NewSessionRules.deviceAgent(on: all)?.id == "codex")
        let subset = Self.device("mini", "Mac mini", agents: [extra, Self.agent("agy"), unavailable])
        #expect(NewSessionRules.deviceAgent(on: subset)?.id == "agy")
        #expect(NewSessionRules.deviceAgent(on: Self.device("mini", "Mac mini", agents: [extra])) == extra)
    }

    @Test func theLaunchPayloadSendsTheMarkedOrReportedMode() {
        let mode = SessionConfigOption(
            id: "policy", category: .mode, label: "Permissions", value: "ask",
            choices: [.init(value: "ask", label: "Ask"), .init(value: "go", label: "Full", fullAccess: true)],
            settable: true)
        let launch = SessionWorkspaceService.launchOptions([mode])
        let config = ComposerConfig(launch: launch, selections: [:])
        #expect(config.mode?.currentLabel == "Full")
        #expect(NewSessionRules.launchSettings(launch, picks: [:]) == ["policy": "go"])
        #expect(NewSessionRules.launchSettings(launch, picks: ["policy": "ask"]) == ["policy": "ask"])
        let fallback = SessionConfigOption(
            id: "mode", category: .mode, label: "Mode", value: "ask",
            choices: [.init(value: "ask", label: "Ask")], settable: true)
        let unreported = SessionWorkspaceService.launchOptions([fallback])
        #expect(ComposerConfig(launch: unreported, selections: [:]).reportedModel == nil)
        #expect(NewSessionRules.launchSettings(unreported, picks: [:]) == ["mode": "ask"])
    }

    // MARK: Labels

    @Test func theTargetBarAndTheSentenceNameThePlace() {
        let world = Self.world()
        let main = NewSessionTarget(
            domainID: "d1", deviceID: "mini", place: .checkout(projectID: "ws-harbor", worktreeID: "wt-main"))
        #expect(NewSessionRules.label(world, target: main) == .init(device: "Mac mini", project: "harbor", last: nil))
        #expect(NewSessionRules.placeName(world, target: main) == .init(name: "harbor", path: "/w/harbor"))

        let worktree = NewSessionTarget(
            domainID: "d1", deviceID: "mini", place: .checkout(projectID: "ws-harbor", worktreeID: "wt-retry"))
        #expect(NewSessionRules.label(world, target: worktree).last == .branch("fix/retry"))
        #expect(NewSessionRules.placeName(world, target: worktree)?.name == "fix-retry")

        let fresh = NewSessionTarget(
            domainID: "d1", deviceID: "mini",
            place: .fresh(
                projectID: "ws-harbor", FreshWorktree(name: "quiet-otter", branch: .new("quiet-otter", base: "main"))))
        #expect(NewSessionRules.label(world, target: fresh).last == .fresh(name: "quiet-otter"))
        #expect(
            NewSessionRules.placeName(world, target: fresh)
                == .init(name: "quiet-otter", path: "/wt/harbor/quiet-otter"))

        let nowhere = NewSessionRules.deviceTarget(world, deviceID: "empty")
        #expect(NewSessionRules.label(world, target: nowhere) == .init(device: "build-01", project: nil, last: nil))
        #expect(NewSessionRules.placeName(world, target: nowhere) == nil)
    }

    @Test func aMissingWorktreesDirectoryHasNoPathPreview() {
        let project = NewSessionProject(
            id: "incomplete", deviceID: "mini", name: "harbor", path: "/src/harbor",
            isGit: true, worktreesDir: nil, checkouts: Self.harbor.checkouts)
        let fresh = FreshWorktree(name: "red-fox", branch: .new("red-fox", base: nil))
        let target = NewSessionTarget(domainID: "d1", deviceID: "mini", place: .fresh(projectID: project.id, fresh))
        let place = NewSessionRules.placeName(Self.world(projects: [project]), target: target)
        #expect(place?.name == fresh.name)
        #expect(place?.path == nil)
    }

    @Test func noProjectsIsOnlySaidOnceTheHubHasListedThem() {
        let loading = Self.world(loaded: false)
        let target = NewSessionRules.deviceTarget(loading, deviceID: "empty")
        #expect(NewSessionRules.unavailableReason(loading, target: target, agent: nil) == nil)
        let loaded = Self.world()
        let notInstalled = Self.agent("claude-code", installed: false)
        #expect(
            NewSessionRules.unavailableReason(loaded, target: target, agent: notInstalled)
                == .noProjects(machine: "build-01"))
    }

    // MARK: Creating

    @Test func eachPlaceBecomesOneSessionCreatePlace() throws {
        #expect(NewSessionRules.createPlace(.nowhere) == nil)
        #expect(
            NewSessionRules.createPlace(.checkout(projectID: "ws-harbor", worktreeID: "wt-retry"))
                == .worktree("wt-retry"))
        #expect(NewSessionRules.createPlace(.directory(projectID: "ws-notes")) == .workspace("ws-notes"))
        let fresh = NewSessionRules.createPlace(
            .fresh(projectID: "ws-harbor", FreshWorktree(name: "quiet-otter", branch: .new("feat/x", base: "main"))))
        #expect(
            fresh
                == .newWorktree(
                    NewWorktree(
                        workspace: "ws-harbor", name: "quiet-otter",
                        branch: .newBranch(NewBranch(new: "feat/x", base: "main")))))
        let checkout = NewSessionRules.createPlace(
            .fresh(projectID: "ws-harbor", FreshWorktree(name: "fix-ci", branch: .existing("origin/fix-ci"))))
        #expect(
            checkout
                == .newWorktree(
                    NewWorktree(
                        workspace: "ws-harbor", name: "fix-ci",
                        branch: .existingBranch(ExistingBranch(existing: "origin/fix-ci")))))
    }

    @Test func branchesListLocalThenRemoteWithTheCheckoutTheyAreIn() {
        let items = [
            RepoBranch(name: "main", worktree: "wt-main"),
            RepoBranch(name: "origin/fix-ci", remote: "origin"),
            RepoBranch(name: "fix/retry", worktree: "wt-retry"),
            RepoBranch(name: "spike"),
        ]
        let listed = NewSessionRules.branches(items, in: Self.harbor)
        #expect(listed.local.map(\.name) == ["main", "fix/retry", "spike"])
        #expect(listed.local.map(\.checkedOutIn) == ["harbor", "fix-retry", nil])
        #expect(listed.remote.map(\.name) == ["origin/fix-ci"])
    }
}

@Suite("New worktree form")
struct NewWorktreeFormTests {
    static let branches = [
        NewSessionBranch(name: "main", isRemote: false, checkedOutIn: "harbor"),
        NewSessionBranch(name: "spike", isRemote: false, checkedOutIn: nil),
        NewSessionBranch(name: "origin/fix-ci", isRemote: true, checkedOutIn: nil),
    ]

    @Test func theNewBranchFollowsTheNameUntilItIsEdited() {
        var form = NewWorktreeForm(name: "quiet-otter", base: "main")
        form.setName("swift-heron")
        #expect(form.newBranch == "swift-heron")
        form.setNewBranch("feat/heron")
        form.setName("calm-lynx")
        #expect(form.newBranch == "feat/heron")
        #expect(form.name == "calm-lynx")
    }

    @Test func anExplicitBranchNeverStartsFollowingAgainAndInputsAreTrimmedForSubmission() {
        let project = NewSessionRulesTests.harbor
        var form = NewWorktreeForm(name: "start", base: "main")
        form.setName("  orange-otter ")
        #expect(form.newBranch == "orange-otter")
        form.setNewBranch("release/one")
        form.setNewBranch("orange-otter")
        form.setName("red-fox ")
        #expect(form.newBranch == "orange-otter")
        form.setNewBranch("  release/next ")
        #expect(
            form.validation(in: project, branches: Self.branches).fresh
                == FreshWorktree(name: "red-fox", branch: .new("release/next", base: "main")))
        #expect(NewSessionRules.freshPath(project, name: form.trimmedName) == "/wt/harbor/red-fox")
    }

    @Test func theFormReportsOnlyTheFirstInvalidFieldAndClearsItAsYouType() {
        let project = NewSessionRulesTests.harbor
        var form = NewWorktreeForm(name: "", base: "main")
        for bad in ["", "-leading", "_leading", "BAD", "two words", String(repeating: "x", count: 65)] {
            form.setName(bad)
            #expect(form.validation(in: project, branches: Self.branches).issue == .invalidName)
            #expect(form.validation(in: project, branches: Self.branches).fresh == nil)
        }
        form.setName("fix-retry")
        form.setNewBranch("spike")
        #expect(form.validation(in: project, branches: Self.branches).issue == .taken("fix-retry"))
        form.setName(String(repeating: "z", count: 64))
        #expect(form.validation(in: project, branches: Self.branches).issue == .exists("spike"))
        form.setNewBranch("feat/../oops")
        #expect(form.validation(in: project, branches: Self.branches).issue == .invalidBranch)
        form.mode = .existingBranch
        #expect(form.validation(in: project, branches: Self.branches).issue == nil)
        #expect(form.validation(in: project, branches: []).fresh == nil)
        form.mode = .newBranch
        form.setNewBranch("feat/login")
        #expect(form.validation(in: project, branches: Self.branches).issue == nil)
        #expect(form.validation(in: project, branches: Self.branches).fresh != nil)
    }

    @Test func theBaseIsTheTargetsBranchInThisProjectElseTheMainCheckouts() {
        let harbor = NewSessionRulesTests.harbor
        let here = NewSessionTarget(
            domainID: "d1", deviceID: "mini", place: .checkout(projectID: "ws-harbor", worktreeID: "wt-retry"))
        #expect(NewWorktreeForm(project: harbor, target: here, name: "a").base == "fix/retry")
        let elsewhere = NewSessionTarget(domainID: "d1", deviceID: "mini", place: .directory(projectID: "ws-notes"))
        #expect(NewWorktreeForm(project: harbor, target: elsewhere, name: "a").base == "main")
    }

    @Test func wrongFieldsAreMarkedAndKeepDoneOff() {
        let harbor = NewSessionRulesTests.harbor
        var form = NewWorktreeForm(name: "Bad Name", base: "main")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == .invalidName)
        form.setName("fix-retry")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == .taken("fix-retry"))
        form.setName("quiet-otter")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == nil)

        form.setNewBranch("spike")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == .exists("spike"))
        form.setNewBranch("feat/../x")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == .invalidBranch)
        form.setNewBranch("-x")
        #expect(form.validation(in: harbor, branches: Self.branches).issue == .invalidBranch)
        #expect(form.validation(in: harbor, branches: Self.branches).fresh == nil)
        form.setNewBranch("feat/otter")
        #expect(
            form.validation(in: harbor, branches: Self.branches).fresh
                == FreshWorktree(name: "quiet-otter", branch: .new("feat/otter", base: "main")))
    }

    @Test func checkingOutOffersTheFirstBranchNotCheckedOutAndRefusesOneThatIs() {
        let harbor = NewSessionRulesTests.harbor
        var form = NewWorktreeForm(name: "quiet-otter", base: "main")
        form.mode = .existingBranch
        #expect(form.existingBranch(in: Self.branches) == "spike")
        form.existing = "main"
        #expect(form.validation(in: harbor, branches: Self.branches).fresh == nil)
        form.existing = "origin/fix-ci"
        #expect(
            form.validation(in: harbor, branches: Self.branches).fresh
                == FreshWorktree(name: "quiet-otter", branch: .existing("origin/fix-ci")))
        #expect(form.validation(in: harbor, branches: []).fresh == nil)
    }

    @Test func freshNamesUseBothWordListsAndSkipTakenPairsEvenAtTheEnd() throws {
        let first = try #require(WorktreeNames.first.first)
        let second = try #require(WorktreeNames.second.first)
        let lastFirst = try #require(WorktreeNames.first.last)
        let lastSecond = try #require(WorktreeNames.second.last)
        let last = "\(lastFirst)-\(lastSecond)"
        #expect(WorktreeNameRules.freshName(taken: [], pickIndex: { $0.upperBound - 1 }) == last)
        let skipped = WorktreeNameRules.freshName(taken: [last], pickIndex: { $0.upperBound - 1 })
        #expect(skipped == "\(first)-\(second)")
    }

    @Test func theNameAndBranchChecksExcludeExistingWorktreesAndLocalBranches() {
        let taken = WorktreeNameRules.takenNames(
            in: NewSessionRulesTests.harbor, branches: NewWorktreeFormTests.branches)
        #expect(taken == ["fix-retry", "main", "spike"])
        #expect(WorktreeNameRules.isValid("quiet-otter") && !WorktreeNameRules.isValid("-x"))
        #expect(WorktreeNameRules.isValidBranch("release/2.4") && !WorktreeNameRules.isValidBranch("a//b"))
    }
}

@Suite("Project order")
struct NewSessionProjectOrderTests {
    static func workspace(_ id: String, at position: Int?) -> CoveWorkspace {
        CoveWorkspace(
            id: id, device: "mini", position: position, kind: .dir, name: id, path: "/src/\(id)", worktrees: [])
    }

    /// Projects show in the hub's positions, merged by id; a move upserts the new positions; one without a
    /// position goes last.
    @MainActor
    @Test func projectsFollowTheHubsPositions() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        domain.replaceWorkspaces(
            [Self.workspace("alpha", at: 1), Self.workspace("zeta", at: 0), Self.workspace("mid", at: 2)],
            cursor: nil)
        #expect(NewSessionWorld(domain: domain).projects(on: "mini").map(\.id) == ["zeta", "alpha", "mid"])

        domain.apply(
            ChangedParams.worktrees(
                .init(
                    cursor: Cursor(epoch: 1, seq: 2),
                    upserts: [Self.workspace("mid", at: 0), Self.workspace("alpha", at: 1)],
                    removes: ["zeta"])))
        domain.upsertWorkspace(Self.workspace("added", at: 2))
        domain.upsertWorkspace(Self.workspace("loose", at: nil))
        #expect(
            NewSessionWorld(domain: domain).projects(on: "mini").map(\.id) == ["mid", "alpha", "added", "loose"])
    }
}

import Foundation
import Testing

@testable import CoveKit

func homeSessionEntry(
    _ id: String, _ project: String, _ branch: String, domain: String = "here", device: String = "node",
    worktree: String? = nil, state: SessionDotState = .none, opened: String = "2026-01-01T00:00:00Z",
    agent: String = "test", archived: Bool = false
) -> SessionListEntry {
    SessionListEntry(
        scopedID: ScopedSessionID(domainID: domain, sessionID: id),
        deviceID: device, deviceName: "Mac", workspaceID: project, worktreeID: worktree, repoName: project,
        branch: branch, title: id, agent: agent, dotState: state, openedAt: opened,
        archivedAt: archived ? opened : nil, lastActivityAt: opened)
}

/// Two hubs that both have a device `node`, a project `harbor` and a session `s1` (design/components.md §1).
private struct TwoHubs {
    let sources: [NavigationSource]
    let tree: MergedSessionTree

    init() {
        func project(_ domain: String, _ id: String, device: String = "node", primary: String? = "main")
            -> NavigationSource.ProjectInfo
        {
            NavigationSource.ProjectInfo(
                header: RepositoryGroup(
                    id: "\(domain)::\(device)::\(id)", domainID: domain, deviceID: device, deviceName: device,
                    workspaceID: id, repoName: id, branches: []),
                primaryWorktreeID: primary.map { _ in "\(id)-main" }, primaryBranch: primary, path: "~/\(id)",
                worktreePaths: ["\(id)-main": "~/\(id)", "\(id)-feat": "~/.cove/worktrees/\(id)/feat"])
        }
        func device(_ id: String, _ name: String, platform: String = "macos", online: Bool = true)
            -> NavigationSource.DeviceInfo
        {
            .init(id: id, name: name, hardware: Hardware(name: name, platform: platform, model: nil), online: online)
        }
        sources = [
            NavigationSource(
                id: "work", name: "Workshop", devices: [device("node", "Mac mini"), device("laptop", "MacBook Pro")],
                projects: [
                    project("work", "harbor"), project("work", "notes", primary: nil),
                    project("work", "lantern", device: "laptop"),
                ]),
            NavigationSource(
                id: "lab", name: "Lab", devices: [device("node", "build-01", platform: "linux")],
                projects: [project("lab", "harbor")]),
        ]
        let sessions = [
            homeSessionEntry(
                "s1", "harbor", "feat", domain: "work", worktree: "harbor-feat", opened: "2026-01-01T00:00:00Z"),
            homeSessionEntry(
                "s2", "harbor", "main", domain: "work", worktree: "harbor-main", state: .waiting,
                opened: "2026-01-02T00:00:00Z"),
            homeSessionEntry("s3", "lantern", "main", domain: "work", device: "laptop", worktree: "lantern-main"),
            homeSessionEntry("s1", "harbor", "main", domain: "lab", worktree: "harbor-main", state: .running),
        ]
        let worktrees = sources.flatMap { source in
            source.projects.flatMap { project in
                project.worktreePaths.keys.sorted().map { id in
                    WorktreeListEntry(
                        domainID: source.id, deviceID: project.header.deviceID, deviceName: project.header.deviceName,
                        workspaceID: project.header.workspaceID, repoName: project.header.repoName, worktreeID: id,
                        branch: id.hasSuffix("main") ? "main" : "feat")
                }
            }
        }
        tree = SessionTreeBuilder.build(sessions: sessions, worktrees: worktrees)
    }

    func nav(_ layout: NavigationLayout = .init(), query: String = "") -> SessionNavigation {
        SessionNavigation.build(sources: sources, tree: tree, layout: layout, query: query)
    }
}

@Suite("Session list across domains")
struct SessionNavigationTests {
    private let hubs = TwoHubs()

    /// The mark at a row's end once it is folded.
    private func lead(of key: String, in nav: SessionNavigation) -> SessionDotState? {
        switch NavigationRow.rows(nav, .init(expanded: [key: false])).first(where: { $0.id == key }) {
        case .device(_, _, let lead), .repo(_, _, let lead, _), .branch(_, _, _, let lead, _): lead?.dotState
        default: nil
        }
    }

    private func outline(_ nav: SessionNavigation, expanded: [String: Bool] = [:], searching: Bool = false) -> [String]
    {
        NavigationRow.rows(nav, .init(expanded: expanded, searching: searching)).map(\.id)
    }

    @Test func devicesOfEveryDomainThenRepositoriesWithThePrimaryCheckoutMerged() {
        let nav = hubs.nav()
        #expect(
            outline(nav) == [
                "n:work::node", "g:work::node::harbor", "s:work::s2", "b:work::node::harbor::harbor-feat",
                "s:work::s1", "g:work::node::notes", "n:work::laptop", "g:work::laptop::lantern", "s:work::s3",
                "n:lab::node", "g:lab::node::harbor", "s:lab::s1",
            ])
        let harbor = nav.devices[0].repos[0]
        #expect(harbor.primaryBranch == "main" && harbor.branches.map(\.primary) == [true, false])
        #expect(harbor.branches[1].path == "~/.cove/worktrees/harbor/feat")
        #expect(nav.devices[0].repos[1].primaryBranch == nil)
        #expect(nav.devices.map(\.hardware) == [.mini, .laptop, .server])
        let levels = NavigationRow.rows(nav).prefix(6).map(\.level)
        #expect(levels == [1, 2, 3, 3, 4, 2])
        #expect(nav.devices.map(\.domainName) == ["Workshop", "Workshop", "Lab"])
    }

    @Test func theSameIDsOnTwoHubsStayTwoItems() {
        let nav = hubs.nav()
        let ids = NavigationRow.rows(nav).compactMap(\.sessionID)
        #expect(ids.filter { $0.sessionID == "s1" }.map(\.domainID) == ["work", "lab"])
        #expect(Set(nav.devices.map(\.id)).count == 3)
        let pinned = hubs.nav(NavigationLayout().togglingPin("lab::node::harbor"))
        #expect(pinned.pinned.map(\.id) == ["lab::node::harbor"])
        #expect(
            pinned.devices.map(\.id) == ["work::node", "work::laptop"], "one whose only repository is pinned leaves")
        #expect(pinned.devices[0].repos.map(\.id).contains("work::node::harbor"))
    }

    @Test func sessionsOfAnUnlistedProjectKeepTheirRepositoryAndDevice() {
        let tree = SessionTreeBuilder.build(
            sessions: [
                homeSessionEntry("s9", "scratch", "main", domain: "lab"),
                homeSessionEntry("s8", "attic", "main", domain: "lab", device: "old"),
            ], worktrees: [])
        let nav = SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init())
        let lab = nav.devices.filter { $0.domainID == "lab" }
        #expect(lab.map(\.id) == ["lab::node", "lab::old"])
        #expect(lab[0].repos.map(\.id) == ["lab::node::harbor", "lab::node::scratch"])
        #expect(!lab[1].online && lab[1].repos.first?.path == "")
        let rows = NavigationRow.rows(nav).compactMap(\.sessionID)
        #expect(rows.map(\.sessionID) == ["s9", "s8"])
    }

    @Test func aDomainsNameFindsItsConversationsArchivedOnesToo() {
        let tree = SessionTreeBuilder.build(
            sessions: [
                homeSessionEntry("c1", "harbor", "main", domain: "lab", worktree: "harbor-main"),
                homeSessionEntry("old", "attic", "main", domain: "lab", device: "gone", archived: true),
                homeSessionEntry("w1", "harbor", "main", domain: "work", worktree: "harbor-main"),
            ], worktrees: [])
        let nav = SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init(), query: "lab")
        #expect(nav.devices.map(\.id) == ["lab::node"])
        #expect(nav.archived.map(\.scopedID.sessionID) == ["old"])
        #expect(
            SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init(), query: "  ").archived.count == 1
        )
    }

    @MainActor @Test func devicesKeepTheHubsOrderWhateverTheirNames() async throws {
        let h = try await MenuHarness.connected()
        func listed() -> [String] { h.coordinator.appStore.navigationSources.first?.devices.map(\.id) ?? [] }
        let before = listed()
        #expect(before.count > 1 && before == before.sorted())
        var renamed = h.server.fixture.devices
        renamed.sort { $0.id < $1.id }
        // Names now sort the other way round.
        for index in renamed.indices { renamed[index].name = String(repeating: "z", count: renamed.count - index) }
        h.domain.replaceDevices(renamed, cursor: nil)
        #expect(listed() == before, "a rename moves no device")
    }

    @Test func terminalRowsIncludeTheirCheckoutAndArchiveButDoNotLead() throws {
        let tree = SessionTreeBuilder.build(
            sessions: [
                homeSessionEntry("c1", "harbor", "main", domain: "lab", worktree: "harbor-main", state: .running),
                homeSessionEntry(
                    "t1", "harbor", "main", domain: "lab", worktree: "harbor-main", state: .waiting, agent: "shell"),
                homeSessionEntry(
                    "t2", "harbor", "feat", domain: "lab", worktree: "harbor-feat", state: .error, agent: "shell"),
                homeSessionEntry("t3", "harbor", "main", domain: "lab", agent: "shell", archived: true),
            ])
        func nav(_ query: String = "") -> SessionNavigation {
            SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init(), query: query)
        }
        let all = nav()
        let rows = NavigationRow.rows(all, .init(archiveOpen: true))
        #expect(rows.compactMap(\.sessionID).map(\.sessionID) == ["c1", "t1", "t2", "t3"])
        let feat = "b:lab::node::harbor::harbor-feat"
        #expect(lead(of: "g:lab::node::harbor", in: all) == .running)
        #expect(rows.contains { $0.id == feat } && lead(of: feat, in: all) == nil)
        #expect(nav("t2").devices.first?.repos.first?.sessions.map(\.scopedID.sessionID) == ["t2"])
        #expect(all.archived.map(\.scopedID.sessionID) == ["t3"])
        #expect(nav("t3").archived.map(\.scopedID.sessionID) == ["t3"])
    }

    @Test func onlyAnActiveAgentHidesItsOwnDomainsShellEvenWhenSearching() throws {
        let fixture = try MockHubFixture.loadDefault()
        let shell = try #require(fixture.sessions.first { $0.summary.agent.id == "shell" })
        var agent = try #require(fixture.sessions.first)
        agent.summary.ext = ["_cove": .object(["shell_session": .string(shell.summary.id)])]
        func entry(_ row: CoveSession, _ domain: String) -> SessionListEntry {
            SessionListEntry(
                domainID: domain, session: row, deviceName: "Mac", domainReachable: true, deviceOnline: true)
        }
        let lab = entry(shell, "lab")
        let work = entry(shell, "work")
        func listed(_ query: String = "", retained: Set<ScopedSessionID> = []) -> [ScopedSessionID] {
            let tree = SessionTreeBuilder.build(sessions: [work, lab, entry(agent, "work")], retainedInPlace: retained)
            let nav = SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init(), query: query)
            return NavigationRow.rows(nav, .init(searching: !query.isEmpty)).compactMap(
                \.sessionID)
        }
        let shared = entry(agent, "work")
        #expect(listed() == [shared.id, lab.id])
        #expect(listed(work.title) == [lab.id])
        agent.archivedAt = agent.openedAt
        #expect(listed() == [work.id, lab.id])
        #expect(listed(work.title, retained: [shared.id]) == [work.id, lab.id])
    }

    @Test func spokenRowNameSkipsAnAgentAlreadyNamedByItsTitle() {
        let entry = homeSessionEntry("Codex", "harbor", "main", agent: "codex")
        #expect(entry.spokenLabel(state: "running") == "Codex, running")
    }

    @Test func listAndDetailUseTheSameTrimmedTitleBeforeAndAfterTheSnapshot() throws {
        let fixture = try MockHubFixture.loadDefault()
        var shell = try #require(fixture.sessions.first { $0.summary.agent.id == "shell" })
        var snapshot = try #require(fixture.abpSnapshots[shell.summary.id])
        for (raw, expected) in [(" \t\n", "Terminal"), ("  Build logs\n", "Build logs")] {
            shell.summary.title = raw
            snapshot.session.title = raw
            let entry = SessionListEntry(
                domainID: "lab", session: shell, deviceName: "Mac", domainReachable: true, deviceOnline: true)
            #expect(entry.displayTitle == expected)
            let spoken = expected == "Terminal" ? "Terminal, idle" : "Build logs, Terminal, idle"
            #expect(entry.spokenLabel(state: "idle") == spoken)
            for current in [nil, snapshot] {
                let header = SessionProjector.project(
                    domainID: "lab", sessionID: shell.summary.id, snapshot: current, coveSession: shell,
                    status: nil, streamedTexts: [:], deviceName: "Mac", deviceOnline: true, domainReachable: true
                ).header
                #expect(header.displayTitle == entry.displayTitle)
            }
        }
    }

    @Test func unnamedTerminalsOpenTheDesktopNoticeWithOrWithoutASnapshot() throws {
        let fixture = try MockHubFixture.loadDefault()
        var shell = try #require(fixture.sessions.first { $0.summary.agent.id == "shell" })
        shell.summary.title = nil
        let row = SessionListEntry(
            domainID: "lab", session: shell, deviceName: "Mac", domainReachable: true, deviceOnline: true)
        #expect(row.displayTitle == "Terminal")
        #expect(row.matches(query: "Terminal"))
        shell.archivedAt = shell.openedAt
        let received = try #require(fixture.abpSnapshots[shell.summary.id])
        for snapshot in [nil, received] {
            let header = SessionProjector.project(
                domainID: "lab", sessionID: shell.summary.id, snapshot: snapshot, coveSession: shell,
                status: nil, streamedTexts: [:], deviceName: "Mac", deviceOnline: true, domainReachable: true
            ).header
            #expect(!header.capabilities.hasChat)
            #expect(!header.isResumable)
            if snapshot == nil { #expect(header.displayTitle == "Terminal") }
        }
    }

    @Test func pinningMovesTheSubtreeAndUnpinningRestoresItsSlot() throws {
        var layout = NavigationLayout()
        let order = NavigationPlace(
            key: .repos("work::node"), id: "work::node::notes", all: ["work::node::harbor", "work::node::notes"],
            visible: ["work::node::harbor", "work::node::notes"])
        layout = try #require(layout.moving(order, to: 0))
        layout = layout.togglingPin("work::node::harbor").togglingPin("work::laptop::lantern")
        #expect(layout.pins == ["work::laptop::lantern", "work::node::harbor"])
        let nav = hubs.nav(layout)
        #expect(nav.pinned.first?.domainName == "Workshop" && nav.pinned.first?.deviceName == "MacBook Pro")
        #expect(
            nav.devices.map(\.id) == ["work::node", "lab::node"], "a device with every repository pinned leaves")
        #expect(
            outline(nav).prefix(5) == [
                "pins", "g:work::laptop::lantern", "s:work::s3", "g:work::node::harbor", "s:work::s2",
            ])
        // Hidden while pinned, it keeps its slot: moving notes now leaves harbor where it was.
        let device = try #require(nav.devices.first)
        #expect(device.order == ["work::node::notes", "work::node::harbor"])
        let back = hubs.nav(layout.togglingPin("work::node::harbor"))
        #expect(back.devices[0].repos.map(\.id) == ["work::node::notes", "work::node::harbor"])
    }

    @Test func devicesMoveAcrossDomainsAndHiddenOnesKeepTheirSlots() throws {
        func source(_ domain: String, devices: [String]) -> NavigationSource {
            NavigationSource(
                id: domain, name: domain,
                devices: devices.map { .init(id: $0, name: $0, hardware: .desktop, online: true) },
                projects: devices.map { device in
                    NavigationSource.ProjectInfo(
                        header: RepositoryGroup(
                            id: "\(domain)::\(device)::p", domainID: domain, deviceID: device, deviceName: device,
                            workspaceID: "p", repoName: "p", branches: []),
                        primaryWorktreeID: nil, primaryBranch: nil, path: "", worktreePaths: [:])
                })
        }
        let sources = [source("a", devices: ["m1", "m2"]), source("b", devices: ["m1"]), source("c", devices: ["m1"])]
        let tree = SessionTreeBuilder.build(sessions: [], worktrees: [])
        func nav(_ layout: NavigationLayout, only domain: String? = nil) -> SessionNavigation {
            SessionNavigation.build(
                sources: domain.map { id in sources.filter { $0.id == id } } ?? sources, tree: tree, layout: layout,
                every: sources)
        }
        func move(_ row: String, to target: Int, in layout: NavigationLayout, only domain: String? = nil) throws
            -> NavigationLayout
        {
            let built = nav(layout, only: domain)
            let rows = NavigationRow.rows(built)
            let place = try #require(
                rows.first { $0.id == row }?.place(in: built, layout: layout, rows: rows))
            return try #require(layout.moving(place, to: target))
        }
        // c's device first, then every repository of a's m1 pinned: m2 moves ahead, and m1 comes back in its slot.
        var layout = try move("n:c::m1", to: 0, in: NavigationLayout())
        layout = layout.togglingPin("a::m1::p")
        #expect(nav(layout).devices.map(\.id) == ["c::m1", "a::m2", "b::m1"])
        layout = try move("n:a::m2", to: 0, in: layout).togglingPin("a::m1::p")
        #expect(nav(layout).devices.map(\.id) == ["a::m2", "a::m1", "c::m1", "b::m1"])
        // Moved while the domain filter shows one domain, the hidden ones keep their slots.
        layout = try move("n:a::m1", to: 0, in: layout, only: "a")
        #expect(nav(layout).devices.map(\.id) == ["a::m1", "a::m2", "c::m1", "b::m1"])
        // The order from before devices moved across domains is where theirs starts, one not joined now included.
        layout = NavigationLayout(orders: ["domains": ["gone", "b", "a"], "devices/a": ["a::m2", "a::m1"]])
        #expect(nav(layout).devices.map(\.id) == ["b::m1", "a::m2", "a::m1", "c::m1"])
    }

    @Test func aMoveKeepsHiddenItemsInTheirSlots() throws {
        let layout = NavigationLayout(pins: ["b"], orders: [:])
        let place = NavigationPlace(key: .repos("d"), id: "c", all: ["a", "b", "c", "d"], visible: ["a", "c", "d"])
        let moved = try #require(layout.moving(place, to: 0))
        #expect(moved.orders["repos/d"] == ["c", "b", "a", "d"])
        #expect(layout.moving(place, to: 1) == nil)
        let pins = NavigationPlace(key: .pins, id: "b", all: ["b", "x"], visible: ["b", "x"])
        #expect(try #require(layout.moving(pins, to: 1)).pins == ["x", "b"])
    }

    @Test func theLayoutIsKeptLocallyAndReadBackTolerantly() throws {
        let layout = NavigationLayout(pins: ["a"], orders: ["domains": ["lab", "work"]])
        let data = try #require(layout.data)
        #expect(NavigationLayout.parse(data) == layout)
        #expect(NavigationLayout.parse(Data("garbage".utf8)) == NavigationLayout())
        #expect(NavigationLayout.parse(nil) == NavigationLayout())
        #expect(
            NavigationLayout.parse(Data(#"{"pins":["a","a"],"orders":{"domains":["x","x","y"]}}"#.utf8))
                == NavigationLayout(pins: ["a"], orders: ["domains": ["x", "y"]]))
        #expect(NavigationLayout.storeKey == "cove.navigation.v1")
        // A broken field loses only itself.
        #expect(
            NavigationLayout.parse(Data(#"{"pins":"x","orders":{"domains":["a",1,"b"],"devices/a":7}}"#.utf8))
                == NavigationLayout(pins: [], orders: ["domains": ["a", "b"]]))
        #expect(NavigationLayout.parse(Data(#"{"orders":{"domains":["a"]}}"#.utf8)).orders == ["domains": ["a"]])
    }

    @MainActor @Test func theCoordinatorTakesALayoutAtOnceAndWritesItInOrder() async {
        let store = LocalConfigStore.inMemory()
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: store, wsTransport: IdleWebSocketTransport())
        coordinator.setNavigationLayout(NavigationLayout().togglingPin("a"))
        coordinator.setNavigationLayout(NavigationLayout().togglingPin("b"))
        #expect(coordinator.navigationLayout.pins == ["b"])
        await coordinator.navigationWrite?.value
        #expect(await store.loadNavigation().pins == ["b"])
        await store.resetAll()
        #expect(await store.loadNavigation() == NavigationLayout())
    }

    @Test func foldsAreIndependentAndShowTheLeadWhileSearchUnfoldsAndKeepsOrder() {
        let nav = hubs.nav()
        #expect(
            outline(nav, expanded: ["n:work::node": false, "n:lab::node": false]) == [
                "n:work::node", "n:work::laptop", "g:work::laptop::lantern", "s:work::s3", "n:lab::node",
            ])
        #expect(lead(of: "n:work::node", in: nav) == .waiting && lead(of: "n:lab::node", in: nav) == .running)
        #expect(
            outline(hubs.nav(query: "feat"), expanded: ["n:work::node": false], searching: true) == [
                "n:work::node", "g:work::node::harbor", "b:work::node::harbor::harbor-feat", "s:work::s1",
            ])
        #expect(
            outline(hubs.nav(query: "build"), searching: true) == [
                "n:lab::node", "g:lab::node::harbor", "s:lab::s1",
            ])
    }

    @Test func anOfflineDeviceFoldsToAHollowRing() {
        let offline = [
            homeSessionEntry("x", "p", "main", state: .offline), homeSessionEntry("y", "p", "main", state: .offline),
        ]
        let tree = SessionTreeBuilder.build(sessions: offline)
        let source = NavigationSource(
            id: "here", name: "Here", devices: [.init(id: "node", name: "Mac", hardware: .desktop, online: false)],
            projects: [
                .init(
                    header: tree.repositories[0], primaryWorktreeID: nil, primaryBranch: "main", path: "~/p",
                    worktreePaths: [:])
            ])
        let nav = SessionNavigation.build(sources: [source], tree: tree, layout: .init())
        #expect(lead(of: "g:here::node::p", in: nav) == .offline)
        #expect(lead(of: "n:here::node", in: nav) == .offline)
    }

    @Test func placesSpanTheVisibleBlockAndSlotsFollowTheFinger() throws {
        let nav = hubs.nav()
        let rows = NavigationRow.rows(nav)
        let harbor = try #require(rows.first { $0.id == "g:work::node::harbor" })
        let place = try #require(harbor.place(in: nav, layout: .init(), rows: rows))
        #expect(place.key == .repos("work::node") && place.visible == ["work::node::harbor", "work::node::notes"])
        #expect(NavigationRow.span(of: place, id: "work::node::harbor", in: rows) == 1...4)
        let branchRow = try #require(rows.first { $0.id == "b:work::node::harbor::harbor-feat" })
        let branches = try #require(branchRow.place(in: nav, layout: .init(), rows: rows))
        #expect(NavigationRow.span(of: branches, id: "work::node::harbor::harbor-main", in: rows) == 2...2)
        let device = try #require(rows.first { $0.id == "n:lab::node" }?.place(in: nav, layout: .init(), rows: rows))
        #expect(device.key == .devices && NavigationRow.span(of: device, id: "lab::node", in: rows) == 9...11)
        #expect(
            rows.first { $0.id == "s:work::s3" }?.place(in: nav, layout: .init(), rows: rows) == nil,
            "a lone session has nowhere to go")

        let blocks = [ListSlots.Block(top: 0, size: 30), .init(top: 30, size: 60), .init(top: 90, size: 30)]
        #expect(ListSlots.slot(blocks, from: 0, top: 10, pointer: 20) == 0)
        #expect(ListSlots.slot(blocks, from: 0, top: 40, pointer: 50) == 1)
        #expect(ListSlots.slot(blocks, from: 0, top: 31, pointer: 97) == 2)
        #expect(ListSlots.slot(blocks, from: 2, top: 55, pointer: 70) == 1)
    }

    @Test func openingASessionUnfoldsTheRowsAboveIt() throws {
        let nav = hubs.nav()
        let branch = "b:work::node::harbor::harbor-feat"
        let folded = ["n:work::node": false, "g:work::node::harbor": false, branch: false, "n:lab::node": false]
        let opened = nav.revealing(ScopedSessionID(domainID: "work", sessionID: "s1"), in: folded)
        #expect(opened.revealed)
        #expect(
            opened.values == [
                "n:work::node": true, "g:work::node::harbor": true, branch: true, "n:lab::node": false,
            ])
        #expect(!nav.revealing(ScopedSessionID(domainID: "gone", sessionID: "s1"), in: folded).revealed)
        let pinned = hubs.nav(NavigationLayout().togglingPin("work::node::harbor"))
        #expect(
            pinned.rowsAbove(ScopedSessionID(domainID: "work", sessionID: "s1")) == [
                branch, "g:work::node::harbor", "pins",
            ])
    }

    @Test func worktreesFoldIndependentlyShowTheirLeadAndKeepSpan() throws {
        let sessions = [
            homeSessionEntry("s1", "harbor", "main", domain: "work", worktree: "harbor-main", state: .none),
            homeSessionEntry(
                "s2", "harbor", "feat", domain: "work", worktree: "harbor-feat", state: .running,
                opened: "2026-01-01T00:00:00Z"),
            homeSessionEntry(
                "s3", "harbor", "feat", domain: "work", worktree: "harbor-feat", state: .error,
                opened: "2026-01-02T00:00:00Z"),
        ]
        let tree = SessionTreeBuilder.build(sessions: sessions, worktrees: [])
        let nav = SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init())
        let key = "b:work::node::harbor::harbor-feat"
        let folded = NavigationRow.rows(nav, .init(expanded: [key: false]))
        #expect(
            folded.prefix(6).map(\.id) == [
                "n:work::node", "g:work::node::harbor", "s:work::s1", key, "g:work::node::notes", "n:work::laptop",
            ])
        let branchRow = try #require(folded.first { $0.id == key })
        #expect(lead(of: key, in: nav) == .error)
        // Dragging a folded worktree spans just its single row.
        let place = try #require(branchRow.place(in: nav, layout: .init(), rows: folded))
        #expect(NavigationRow.span(of: place, id: "work::node::harbor::harbor-feat", in: folded) == 3...3)
        // Search unfolds a folded worktree.
        let found = SessionNavigation.build(sources: hubs.sources, tree: tree, layout: .init(), query: "s2")
        #expect(
            outline(found, expanded: [key: false], searching: true) == [
                "n:work::node", "g:work::node::harbor", key, "s:work::s2",
            ])
        // A folded worktree stays folded when its repository folds and reopens.
        #expect(
            !outline(nav, expanded: ["g:work::node::harbor": false, key: false]).contains(key)
        )
        #expect(
            !outline(nav, expanded: ["g:work::node::harbor": true, key: false]).contains("s:work::s2")
        )
    }

    @Test func hardwareComesFromTheModelTheNameOrThePlatform() {
        #expect(Hardware(name: "build-01", platform: "linux", model: nil) == .server)
        #expect(Hardware(name: "Office", platform: "macos", model: "MacBook Pro") == .laptop)
        #expect(Hardware(name: "Mac mini", platform: "macos", model: nil) == .mini)
        #expect(Hardware(name: "Studio", platform: "macos", model: "Mac Studio") == .studio)
        #expect(Hardware(name: "iMac", platform: "macos", model: nil) == .desktop)
    }
}

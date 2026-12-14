import AgentBridgeKit
import CoveKit
import Testing

struct ProjectOrderTests {
    private let projects = ["a", "b", "c"].map { id in
        RepositoryGroup(
            id: id, domainID: "hub", deviceID: "node", deviceName: "Mac",
            workspaceID: id, repoName: id, branches: [])
    }

    @Test func partialPreviewKeepsUnlistedProjectsInOrder() {
        let tree = MergedSessionTree(repositories: projects, archived: [])
        #expect(tree.projects(in: []).map(\.id) == ["a", "b", "c"])
        #expect(tree.projects(in: ["c", "c", "missing"]).map(\.id) == ["c", "a", "b"])
    }

    @Test func repeatedHoverUsesIdentityInBothDirections() throws {
        for (source, order) in [(projects[0], ["b", "a", "c"]), (projects[2], ["a", "c", "b"])] {
            let target = projects[1]
            let first = try #require(
                ProjectMove.hover(
                    original: projects, preview: nil, source: source, hovered: target, displayed: projects))
            #expect(first.order == order)
            let second = ProjectMove.hover(
                original: projects, preview: first, source: source, hovered: target, displayed: projects)
            #expect(second == first)
            #expect(
                ProjectMove.hover(
                    original: projects, preview: second, source: source, hovered: source, displayed: projects) == first)
        }
    }

    @Test func dragBackThroughTheDisplayedSlotsCancelsAtTheOrigin() throws {
        for (from, to) in [(0, 2), (2, 0)] {
            let source = projects[from]
            let tree = MergedSessionTree(repositories: projects, archived: [])
            let far = try #require(ProjectMove(repos: projects, source: source, target: projects[to]))
            func hover(_ move: ProjectMove, at slot: Int) -> ProjectMove? {
                let displayed = tree.projects(in: move.order)
                return ProjectMove.hover(
                    original: projects, preview: move, source: source, hovered: displayed[slot],
                    displayed: displayed)
            }
            #expect(hover(far, at: to) == far)
            let near = try #require(hover(far, at: 1))
            #expect(near.order[1] == source.id)
            #expect(hover(near, at: from) == nil)
        }
    }

    @MainActor
    @Test func removalNotificationBeforeReplyKeepsTheOtherProjectsFailure() async throws {
        let h = try await MenuHarness.connected()
        let server = h.server
        for (name, reason) in [("busy", ProjectFailure.Reason.openSessions(2)), ("away", .offline), ("other", .other)] {
            let projects = [name, "empty"].enumerated().map { index, id in
                CoveWorkspace(
                    id: id, device: h.row.device, position: index, kind: .dir, name: id, path: "/" + id, worktrees: [])
            }
            h.domain.replaceWorkspaces(projects, cursor: Cursor(epoch: 1, seq: 1))
            func project(_ id: String) -> RepositoryGroup? {
                h.coordinator.appStore.mergedSessionTree().repositories.first { $0.workspaceID == id }
            }
            if reason == .other {
                await server.reject(CoveOps.repoRemove.name, name: CoveErrorName.invalidParams.rawValue)
            }
            var actions = ProjectActions()
            actions.confirming = project(name)
            let first = actions.beginRemoval()
            let a = try #require(first)
            actions.finishRemoval(a, failure: await h.coordinator.removeProject(a))
            #expect(actions.failures[a.id]?.reason == reason)

            actions.confirming = project("empty")
            let second = actions.beginRemoval()
            let b = try #require(second)
            #expect(actions.beginRemoval() == nil)
            #expect(actions.removing == [b.id])
            h.domain.apply(.worktrees(.init(cursor: Cursor(epoch: 1, seq: 2), removes: [b.workspaceID])))
            #expect(project("empty") == nil)
            actions.finishRemoval(b, failure: await h.coordinator.removeProject(b))
            #expect(actions.removing.isEmpty && actions.failures.count == 1)
            let remaining = try #require(project(name))
            #expect(actions.failures[remaining.id]?.reason == reason)
        }
        #expect(await server.calls[CoveOps.repoRemove.name]?.count == 6)
    }

    @Test func emptyDetachedCheckoutStaysInEnvironmentOnly() throws {
        var project = NewSessionProjectOrderTests.workspace("a", at: 0)
        project.kind = .git
        project.worktrees = [
            Worktree(id: "main", name: "repo", path: "/repo", branch: "main", main: true, liveSessions: 0),
            Worktree(id: "wt", name: "review", path: "/review", detached: true, main: false, liveSessions: 0),
        ]
        let entries = WorktreeListEntry.entries(domainID: "hub", workspace: project, deviceName: "Mac")
        let tree = SessionTreeBuilder.build(sessions: [], worktrees: entries)
        let repo = try #require(tree.repositories.first)
        #expect(entries.map(\.branch) == ["main", "review"])
        #expect(repo.branches.isEmpty)
        #expect(tree.filtered(query: "rev").repositories.isEmpty)
    }
}

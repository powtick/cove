import AgentBridgeKit
import CoveKit
import Testing

struct ProjectOrderTests {
    private let projects = ["a", "b", "c"].map { id in
        RepositoryGroup(
            id: id, domainID: "hub", deviceID: "node", deviceName: "Mac",
            workspaceID: id, repoName: id, branches: [])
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

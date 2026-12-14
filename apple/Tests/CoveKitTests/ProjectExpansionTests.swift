import CoveKit
import Testing

struct ProjectExpansionTests {
    private let selected = ScopedSessionID(domainID: "here", sessionID: "opened")

    @Test func newSessionWaitsForItsRowAndLaterActivityDoesNotChangeExpansion() throws {
        let first = SessionTreeBuilder.build(sessions: [homeSessionEntry("other", "a", "main")])
        let repo = try #require(first.repositories.first)
        let branch = try #require(repo.branches.first)
        let waiting = first.expansion(saved: [repo.id: false], revealing: selected)
        #expect(!waiting.revealed)
        #expect(waiting.values[branch.id] == false)
        let updated = SessionTreeBuilder.build(sessions: [homeSessionEntry("opened", "a", "main", state: .running)])
        #expect(updated.expansion(saved: waiting.values, revealing: nil).values == waiting.values)
        let opened = updated.expansion(saved: waiting.values, revealing: selected)
        #expect(opened.revealed)
        #expect(opened.values == [repo.id: true, branch.id: true])
        #expect(first.expansion(saved: opened.values, revealing: nil).values == opened.values)
    }

    @Test func plainDirectoryHasNoSyntheticBranchToExpand() throws {
        let tree = SessionTreeBuilder.build(sessions: [homeSessionEntry("opened", "plain", "")])
        let id = try #require(tree.repositories.first?.id)
        let opened = tree.expansion(saved: [id: false], revealing: selected)
        #expect(opened.revealed)
        #expect(opened.values == [id: true])
    }
}

func homeSessionEntry(
    _ id: String, _ project: String, _ branch: String, domain: String = "here", state: SessionDotState = .none
) -> SessionListEntry {
    SessionListEntry(
        scopedID: ScopedSessionID(domainID: domain, sessionID: id),
        deviceID: "node", deviceName: "Mac", workspaceID: project, repoName: "clone",
        branch: branch, title: "same", agent: "test", dotState: state, openedAt: "2026-01-01T00:00:00Z",
        lastActivityAt: "2026-01-01T00:00:00Z")
}

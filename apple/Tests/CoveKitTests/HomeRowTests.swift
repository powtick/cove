import CoveKit
import Testing

@Suite("Home rows")
struct HomeRowTests {
    @Test func sessionRowMenuActionsFollowDeviceAvailability() {
        let session = homeSessionEntry("s", "project", "main")
        #expect(session.menuActions(online: true) == [.newHere, .rename, .copyID, .close])
        #expect(session.menuActions(online: false) == [.rename, .copyID, .close])
    }

    @Test func aCollapsedBranchShowsItsLeadSessionsTimeOnlyWhileIdle() {
        func entry(_ id: String, _ dot: SessionDotState, since: String) -> SessionListEntry {
            SessionListEntry(
                scopedID: ScopedSessionID(domainID: "d", sessionID: id), deviceID: "n", deviceName: "Mac",
                workspaceID: "w", repoName: "r", branch: "main", title: id, agent: "claude-code", dotState: dot,
                openedAt: since, since: since, lastActivityAt: since)
        }
        func branch(_ sessions: [SessionListEntry]) -> BranchGroup {
            BranchGroup(
                id: "b", domainID: "d", deviceID: "n", workspaceID: "w", worktreeID: nil, branch: "main",
                sessions: sessions)
        }
        let idle = branch([
            entry("a", .none, since: "2026-12-10T08:00:00Z"), entry("b", .none, since: "2026-12-11T08:00:00Z"),
        ])
        #expect(idle.collapsedSince == "2026-12-11T08:00:00Z")
        let busy = branch([
            entry("a", .none, since: "2026-12-11T09:00:00Z"), entry("b", .running, since: "2026-12-10T08:00:00Z"),
        ])
        #expect(busy.collapsedDotState == .running)
        #expect(busy.collapsedSince == nil)
        #expect(branch([]).collapsedSince == nil)
    }
}

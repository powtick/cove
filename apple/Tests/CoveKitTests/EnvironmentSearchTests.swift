import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Environment search")
struct EnvironmentSearchTests {
    private let world = NewSessionRulesTests.world()

    @Test func projectHitIncludesEveryCheckoutInOrderWithinTheSelectedDevice() {
        let results = world.search(on: "mini", query: "HAr")
        #expect(results.map(\.title) == ["harbor · main", "harbor · fix-retry"])
        #expect(results.map(\.detail) == [nil, "fix/retry"])
        #expect(results.map(\.running) == [false, true])
        #expect(
            results.map(\.id) == [
                .checkout(projectID: "ws-harbor", worktreeID: "wt-main"),
                .checkout(projectID: "ws-harbor", worktreeID: "wt-retry"),
            ])
        #expect(world.search(on: "mbp", query: "harbor").isEmpty)
        #expect(world.search(on: "mini", query: "unknown").isEmpty)
    }

    @Test func nameAndBranchHitsAreFlatAndDirectoriesRemainSelectableWithoutSessions() {
        for query in ["FIX-R", "x/re", "Retry"] {
            #expect(world.search(on: "mini", query: query).map(\.title) == ["harbor · fix-retry"])
        }
        #expect(world.search(on: "mini", query: "MAIN").map(\.title) == ["harbor · main"])
        let notes = world.search(on: "mini", query: "notes")
        #expect(notes.map(\.title) == ["notes"])
        #expect(notes.first?.id == .directory(projectID: "ws-notes"))
    }

    @Test func sameNamesHaveDistinctTargets() {
        let another = NewSessionProject(
            id: "second", deviceID: "mini", name: "notes", path: "/other/notes",
            isGit: false, worktreesDir: nil, checkouts: [])
        let same = NewSessionRulesTests.world(projects: [another, NewSessionRulesTests.notes])
        #expect(
            same.search(on: "mini", query: "NOTES").map(\.id) == [
                .directory(projectID: "second"), .directory(projectID: "ws-notes"),
            ])
    }

    @MainActor @Test func homeAndPickerShareOneOrderBeforeAndAfterAMove() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord(), now: { Date(timeIntervalSince1970: 1) })
        let store = AppStore(domains: [domain])
        var a = NewSessionProjectOrderTests.workspace("a", at: nil)
        var b = NewSessionProjectOrderTests.workspace("b", at: nil)
        a.name = "Project Z"
        b.name = "Project A"
        domain.replaceWorkspaces([b, a], cursor: nil)
        func verify(_ ids: [String]) {
            let tree = store.mergedSessionTree()
            let picker = NewSessionWorld(domain: domain)
            #expect(tree.repositories.map(\.workspaceID) == ids)
            #expect(tree.filtered(query: "PROJECT").repositories.map(\.workspaceID) == ids)
            #expect(picker.projects(on: "mini").map(\.id) == ids)
            #expect(picker.search(on: "mini", query: "project").map(\.id.projectID) == ids)
        }
        verify(["a", "b"])
        a.position = 1
        b.position = 0
        domain.apply(.worktrees(.init(cursor: Cursor(epoch: 1, seq: 1), upserts: [a, b])))
        verify(["b", "a"])
    }
}

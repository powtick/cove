import CoveKit
import Testing

struct SessionListSearchTests {
    private let selected = ScopedSessionID(domainID: "here", sessionID: "opened")

    @Test func openingSearchResultEndsSearchAndRequestsOneReveal() {
        var search = SessionListSearch()
        search.isSearching = true
        search.query = "same"
        search.finish(opening: selected)
        #expect(!search.isSearching && search.query.isEmpty)
        #expect(search.result == selected)
        search.finish()
        #expect(search.result == nil)
        search.finish(opening: selected)
        #expect(search.result == nil)
    }

    @Test func searchOpensOnlyTheSelectedBranchAndProjectWhenCleared() throws {
        let tree = SessionTreeBuilder.build(sessions: [
            homeSessionEntry("opened", "a", "main", domain: "elsewhere"),
            homeSessionEntry("other", "b", "main"),
            homeSessionEntry("opened", "a", "main"),
            homeSessionEntry("sibling", "a", "review"),
        ])
        let repo = try #require(tree.repositories.first { $0.domainID == "here" && $0.workspaceID == "a" })
        let branch = try #require(repo.branches.first { $0.branch == "main" })
        let folded = Dictionary(
            uniqueKeysWithValues: tree.repositories.flatMap {
                [$0.id] + $0.branches.map(\.id)
            }.map { ($0, false) })
        var search = SessionListSearch()
        search.isSearching = true
        #expect(tree.expansion(saved: folded, revealing: search.result).values == folded)
        search.finish(opening: selected)
        let opened = tree.expansion(saved: folded, revealing: search.result)
        #expect(opened.revealed)
        #expect(opened.values == folded.merging([repo.id: true, branch.id: true]) { _, new in new })
    }
}

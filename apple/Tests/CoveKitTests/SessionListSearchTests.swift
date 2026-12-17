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

    @Test func spacesAloneSearchNothing() {
        var search = SessionListSearch()
        search.query = "  \n"
        #expect(search.needle.isEmpty)
        search.query = " harbor "
        #expect(search.needle == "harbor")
    }
}

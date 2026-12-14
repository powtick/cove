/// Home search state tracks whether search is active, the query, and one result to reveal.
/// The view clears the result after scrolling to it in the unfiltered list.
public struct SessionListSearch: Equatable, Sendable {
    public var isSearching = false
    public var query = ""
    public private(set) var result: ScopedSessionID?

    public init() {}

    public mutating func finish(opening id: ScopedSessionID? = nil) {
        result = isSearching ? id : nil
        isSearching = false
        query = ""
    }
}

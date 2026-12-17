/// Home search state tracks whether search is active, the query, and one result to reveal.
/// The view clears the result after scrolling to it in the unfiltered list.
public struct SessionListSearch: Equatable, Sendable {
    public var isSearching = false
    public var query = ""
    public private(set) var result: ScopedSessionID?

    /// What the list searches for: the query without its surrounding spaces. Spaces alone search nothing, so the
    /// list stays as it is, folds and moves included.
    public var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    public init() {}

    public mutating func finish(opening id: ScopedSessionID? = nil) {
        result = isSearching ? id : nil
        isSearching = false
        query = ""
    }
}

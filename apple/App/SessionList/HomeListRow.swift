import CoveKit
import Foundation

/// Flat list item for `SessionListView` so `List` diffs one level without nested `ForEach` churn: the large title of a
/// wide window, the repository filter, the empty state, a row of the session list across the shown domains (`NavigationRow`, components §1),
/// or what a search finds in a domain the filter hides.
enum HomeListRow: Identifiable {
    case header
    case filter
    case empty
    case row(NavigationRow)
    case elsewhere(DomainHits)

    struct DomainHits: Hashable {
        let id, name: String
        let count: Int
    }

    var id: String {
        switch self {
        case .header: "home-header"
        case .filter: "home-filter"
        case .empty: "home-empty"
        case .row(let row): row.id
        case .elsewhere(let hits): "elsewhere:\(hits.id)"
        }
    }

    var sessionID: ScopedSessionID? {
        if case .row(let row) = self { return row.sessionID }
        return nil
    }

    /// `titled`: the list draws its own title, on a wide window. The repository filter is there with something to pick,
    /// and not over what a search finds, which is in all of them.
    static func build(
        _ nav: SessionNavigation, folds: NavigationFolds, titled: Bool, elsewhere: [DomainHits] = []
    ) -> [HomeListRow] {
        let rows = NavigationRow.rows(nav, folds)
        return (titled ? [.header] : []) + (nav.choices.count > 1 && !folds.searching ? [.filter] : [])
            + (rows.isEmpty ? [.empty] : rows.map { .row($0) }) + elsewhere.map { .elsewhere($0) }
    }
}

/// Secondary module destinations, reached from the Manage tab or a wide window's More menu.
enum HomeModuleDestination: Hashable {
    case tasks
    case plugins
    case devices
    case settings
}

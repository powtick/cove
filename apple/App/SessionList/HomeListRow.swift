import CoveKit
import Foundation

/// Flat list item for `SessionListView` so `List` diffs one level without nested `ForEach` churn: the large title,
/// the empty state, or a row of the session list across every domain (`NavigationRow`, components §1).
enum HomeListRow: Identifiable {
    case header
    case empty
    case row(NavigationRow)

    var id: String {
        switch self {
        case .header: "home-header"
        case .empty: "home-empty"
        case .row(let row): row.id
        }
    }

    var sessionID: ScopedSessionID? {
        if case .row(let row) = self { return row.sessionID }
        return nil
    }

    static func build(_ nav: SessionNavigation, expanded: [String: Bool], archiveOpen: Bool, searching: Bool)
        -> [HomeListRow]
    {
        let rows = NavigationRow.rows(nav, expanded: expanded, archiveOpen: archiveOpen, searching: searching)
        return [.header] + (rows.isEmpty ? [.empty] : rows.map { .row($0) })
    }
}

/// Secondary module destinations reached from the home screen's More menu.
enum HomeModuleDestination: Hashable {
    case tasks
    case devices
    case settings
}

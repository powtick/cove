import CoveKit
import Foundation

/// Flat list item for `SessionListView` so `List` diffs one level without nested `ForEach` churn.
enum HomeListRow: Identifiable {
    case header
    case tasksModule(hasFailure: Bool)
    case devicesModule(hasError: Bool)
    case empty
    case repo(RepositoryGroup, expanded: Bool)
    case branch(BranchGroup, isExpanded: Bool)
    case session(SessionListEntry)
    case archiveHeader(count: Int)
    case archivedSession(SessionListEntry)

    var sessionID: ScopedSessionID? {
        switch self {
        case .session(let entry), .archivedSession(let entry): entry.scopedID
        default: nil
        }
    }

    var id: String {
        switch self {
        case .header: return "home-header"
        case .tasksModule: return "home-tasks"
        case .devicesModule: return "home-devices"
        case .empty: return "home-empty"
        case .repo(let repo, _): return "repo-\(repo.id)"
        case .branch(let branch, _): return "branch-\(branch.id)"
        case .session(let entry): return "session-\(entry.scopedID.storageKey)"
        case .archiveHeader: return "home-archive-header"
        case .archivedSession(let entry): return "archived-\(entry.scopedID.storageKey)"
        }
    }

    /// Builds the flattened Home screen row sequence in a single pass per body evaluation.
    @MainActor
    static func build(
        tree currentTree: MergedSessionTree, coordinator: AppCoordinator,
        isSearching: Bool,
        searchQuery: String,
        isArchiveExpanded: Bool,
        expanded: [String: Bool], order: [String]
    ) -> [HomeListRow] {
        let repos = currentTree.projects(in: order)
        var rows: [HomeListRow] = [.header]
        if !isSearching {
            rows.append(.tasksModule(hasFailure: coordinator.hasFailedScheduledTask))
            rows.append(.devicesModule(hasError: coordinator.hasDeviceModuleError))
        }

        if currentTree.repositories.isEmpty && currentTree.archived.isEmpty {
            rows.append(.empty)
        } else {
            for repo in repos {
                let open = !searchQuery.isEmpty || (expanded[repo.id] ?? true)
                rows.append(.repo(repo, expanded: open))
                guard open else { continue }
                for branch in repo.branches {
                    if branch.branch.isEmpty {
                        rows += branch.sessions.map { .session($0) }
                        continue
                    }
                    let expanded = !searchQuery.isEmpty || (expanded[branch.id] ?? branch.defaultExpanded)
                    rows.append(.branch(branch, isExpanded: expanded))
                    if expanded { rows += branch.sessions.map { .session($0) } }
                }
            }

            if !currentTree.archived.isEmpty {
                rows.append(.archiveHeader(count: currentTree.archived.count))
                if isArchiveExpanded || !searchQuery.isEmpty {
                    rows += currentTree.archived.map { .archivedSession($0) }
                }
            }
        }

        return rows
    }
}

/// Secondary module destinations reachable from the Session List home screen (completed in I2/I3).
enum HomeModuleDestination: Hashable {
    case tasks
    case devices
    case settings
}

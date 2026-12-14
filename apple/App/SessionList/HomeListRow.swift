import CoveKit
import Foundation

/// Flat list item for `SessionListView` so `List` diffs one level without nested `ForEach` churn.
enum HomeListRow: Identifiable {
    case header
    case tasksModule(hasFailure: Bool)
    case devicesModule(hasError: Bool)
    case empty
    case repo(RepositoryGroup, expanded: Bool)
    case branch(BranchGroup, isExpanded: Bool, timeText: String?)
    case session(SessionListEntry, timeText: String)
    case archiveHeader(count: Int)
    case archivedSession(SessionListEntry, timeText: String)

    var sessionID: ScopedSessionID? {
        switch self {
        case .session(let entry, _), .archivedSession(let entry, _): entry.scopedID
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
        case .branch(let branch, _, _): return "branch-\(branch.id)"
        case .session(let entry, _): return "session-\(entry.scopedID.storageKey)"
        case .archiveHeader: return "home-archive-header"
        case .archivedSession(let entry, _): return "archived-\(entry.scopedID.storageKey)"
        }
    }

    /// Builds the flattened Home screen row sequence in a single pass per body evaluation.
    @MainActor
    static func build(
        tree currentTree: MergedSessionTree, coordinator: AppCoordinator,
        isSearching: Bool,
        searchQuery: String,
        isArchiveExpanded: Bool,
        expanded: [String: Bool], order: [String],
        now: Date = Date()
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
                        for session in branch.sessions {
                            rows.append(.session(session, timeText: CoveCopy.shortTime(iso: session.since, now: now)))
                        }
                        continue
                    }
                    let expanded = !searchQuery.isEmpty || (expanded[branch.id] ?? branch.defaultExpanded)
                    rows.append(
                        .branch(
                            branch,
                            isExpanded: expanded,
                            timeText: branch.collapsedSince.map { CoveCopy.shortTime(iso: $0, now: now) }
                        )
                    )
                    if expanded {
                        for session in branch.sessions {
                            rows.append(.session(session, timeText: CoveCopy.shortTime(iso: session.since, now: now)))
                        }
                    }
                }
            }

            if !currentTree.archived.isEmpty {
                rows.append(.archiveHeader(count: currentTree.archived.count))
                if isArchiveExpanded || !searchQuery.isEmpty {
                    for entry in currentTree.archived {
                        let iso = entry.archivedAt ?? entry.lastActivityAt
                        rows.append(.archivedSession(entry, timeText: CoveCopy.shortTime(iso: iso, now: now)))
                    }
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

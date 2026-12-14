import Foundation

/// Pure multi-domain session tree builder (`design/usecases/session-list.json`, `design/components.md` §1 & §3).
public enum SessionTreeBuilder {
    private struct RepoKey: Hashable {
        let domainID: String
        let deviceID: String
        let workspaceID: String
    }

    private struct BranchKey: Hashable {
        let repoKey: RepoKey
        let slot: String
    }

    private struct BranchState {
        let worktreeID: String?
        var branch: String
        var sessions: [SessionListEntry]
    }

    public static func build(
        sessions: [SessionListEntry],
        worktrees: [WorktreeListEntry] = [],
        filterDomainID: String? = nil,
        retainedInPlace: Set<ScopedSessionID> = []
    ) -> MergedSessionTree {
        let filteredSessions =
            filterDomainID.map { domainID in
                sessions.filter { $0.scopedID.domainID == domainID }
            } ?? sessions

        let filteredWorktrees =
            filterDomainID.map { domainID in
                worktrees.filter { $0.domainID == domainID }
            } ?? worktrees

        var active: [SessionListEntry] = []
        var archived: [SessionListEntry] = []

        for entry in filteredSessions {
            if entry.archivedAt != nil, !retainedInPlace.contains(entry.scopedID) {
                archived.append(entry)
            } else {
                active.append(entry)
            }
        }

        active.sort(by: compareActive)
        archived.sort(by: compareArchived)

        var worktreeIDByBranch: [RepoKey: [String: String]] = [:]
        for worktree in filteredWorktrees {
            let repoKey = RepoKey(
                domainID: worktree.domainID,
                deviceID: worktree.deviceID,
                workspaceID: worktree.workspaceID
            )
            worktreeIDByBranch[repoKey, default: [:]][worktree.branch] = worktree.worktreeID
        }

        var repoMeta: [RepoKey: (deviceName: String, repoName: String, earliestOpened: String?)] = [:]
        var branchMeta: [BranchKey: BranchState] = [:]
        var repoOrder: [RepoKey] = []
        var branchOrderByRepo: [RepoKey: [BranchKey]] = [:]

        func ensureRepo(_ key: RepoKey, deviceName: String, repoName: String, openedAt: String?) {
            if let existing = repoMeta[key] {
                let earliest: String?
                if let lhs = existing.earliestOpened, let rhs = openedAt {
                    earliest = SessionStatusRules.compareTimestamps(lhs, rhs) <= 0 ? lhs : rhs
                } else {
                    earliest = existing.earliestOpened ?? openedAt
                }
                repoMeta[key] = (existing.deviceName, existing.repoName, earliest)
            } else {
                repoMeta[key] = (deviceName, repoName, openedAt)
                repoOrder.append(key)
            }
        }

        for session in active {
            let repoKey = RepoKey(
                domainID: session.scopedID.domainID,
                deviceID: session.deviceID,
                workspaceID: session.workspaceID
            )
            let resolvedWorktreeID = session.worktreeID ?? worktreeIDByBranch[repoKey]?[session.branch]
            let slot = resolvedWorktreeID ?? "branch:\(session.branch)"
            let branchKey = BranchKey(repoKey: repoKey, slot: slot)
            ensureRepo(
                repoKey,
                deviceName: session.deviceName,
                repoName: session.repoName,
                openedAt: session.openedAt
            )
            if branchMeta[branchKey] == nil {
                branchOrderByRepo[repoKey, default: []].append(branchKey)
                branchMeta[branchKey] = BranchState(
                    worktreeID: resolvedWorktreeID, branch: session.branch, sessions: [])
            } else if branchMeta[branchKey]?.branch.isEmpty == true {
                branchMeta[branchKey]?.branch = session.branch
            }
            branchMeta[branchKey]?.sessions.append(session)
        }

        for worktree in filteredWorktrees {
            let repoKey = RepoKey(
                domainID: worktree.domainID,
                deviceID: worktree.deviceID,
                workspaceID: worktree.workspaceID
            )
            ensureRepo(
                repoKey,
                deviceName: worktree.deviceName,
                repoName: worktree.repoName,
                openedAt: nil
            )
            let key = BranchKey(repoKey: repoKey, slot: worktree.worktreeID)
            if branchMeta[key]?.branch.isEmpty == true { branchMeta[key]?.branch = worktree.branch }
        }

        let sortedRepoKeys = repoOrder.sorted { lhs, rhs in
            let leftEarliest = repoMeta[lhs]?.earliestOpened
            let rightEarliest = repoMeta[rhs]?.earliestOpened
            switch (leftEarliest, rightEarliest) {
            case (let a?, let b?):
                let cmp = SessionStatusRules.compareTimestamps(a, b)
                if cmp != 0 { return cmp < 0 }
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            case (nil, nil):
                break
            }
            let leftName = repoMeta[lhs]?.repoName ?? ""
            let rightName = repoMeta[rhs]?.repoName ?? ""
            if leftName != rightName { return leftName < rightName }
            if lhs.domainID != rhs.domainID { return lhs.domainID < rhs.domainID }
            if lhs.deviceID != rhs.deviceID { return lhs.deviceID < rhs.deviceID }
            return lhs.workspaceID < rhs.workspaceID
        }

        var repositories: [RepositoryGroup] = []
        repositories.reserveCapacity(sortedRepoKeys.count)

        for repoKey in sortedRepoKeys {
            guard let meta = repoMeta[repoKey] else { continue }
            let rawBranches = branchOrderByRepo[repoKey] ?? []
            let sortedBranches = rawBranches.sorted { lhs, rhs in
                let leftState = branchMeta[lhs]
                let rightState = branchMeta[rhs]
                let leftFirst = leftState?.sessions.first?.openedAt
                let rightFirst = rightState?.sessions.first?.openedAt
                if let leftFirst, let rightFirst {
                    let cmp = SessionStatusRules.compareTimestamps(leftFirst, rightFirst)
                    if cmp != 0 { return cmp < 0 }
                }
                let leftBranch = leftState?.branch ?? ""
                let rightBranch = rightState?.branch ?? ""
                if leftBranch != rightBranch { return leftBranch < rightBranch }
                return lhs.slot < rhs.slot
            }

            let branchGroups: [BranchGroup] = sortedBranches.compactMap { branchKey in
                guard let info = branchMeta[branchKey] else { return nil }
                let id = "\(repoKey.domainID)::\(repoKey.deviceID)::\(repoKey.workspaceID)::\(branchKey.slot)"
                return BranchGroup(
                    id: id,
                    domainID: repoKey.domainID,
                    deviceID: repoKey.deviceID,
                    workspaceID: repoKey.workspaceID,
                    worktreeID: info.worktreeID,
                    branch: info.branch,
                    sessions: info.sessions
                )
            }

            let repoID = "\(repoKey.domainID)::\(repoKey.deviceID)::\(repoKey.workspaceID)"
            repositories.append(
                RepositoryGroup(
                    id: repoID,
                    domainID: repoKey.domainID,
                    deviceID: repoKey.deviceID,
                    deviceName: meta.deviceName,
                    workspaceID: repoKey.workspaceID,
                    repoName: meta.repoName,
                    branches: branchGroups
                )
            )
        }

        return MergedSessionTree(repositories: repositories, archived: archived)
    }

    private static func compareActive(_ lhs: SessionListEntry, _ rhs: SessionListEntry) -> Bool {
        let cmp = SessionStatusRules.compareTimestamps(lhs.openedAt, rhs.openedAt)
        if cmp != 0 {
            return cmp < 0
        }
        if lhs.scopedID.sessionID != rhs.scopedID.sessionID {
            return lhs.scopedID.sessionID < rhs.scopedID.sessionID
        }
        return lhs.scopedID.domainID < rhs.scopedID.domainID
    }

    private static func compareArchived(_ lhs: SessionListEntry, _ rhs: SessionListEntry) -> Bool {
        let leftAt = lhs.archivedAt ?? lhs.lastActivityAt
        let rightAt = rhs.archivedAt ?? rhs.lastActivityAt
        let cmp = SessionStatusRules.compareTimestamps(leftAt, rightAt)
        if cmp != 0 {
            return cmp > 0
        }
        if lhs.scopedID.sessionID != rhs.scopedID.sessionID {
            return lhs.scopedID.sessionID > rhs.scopedID.sessionID
        }
        return lhs.scopedID.domainID > rhs.scopedID.domainID
    }
}

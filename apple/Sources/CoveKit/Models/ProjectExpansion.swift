/// Persist only real choices and the first state of a branch, never the temporary search expansion.
public struct ProjectExpansion: Equatable, Sendable {
    public let values: [String: Bool]
    public let revealed: Bool
}

extension MergedSessionTree {
    public func expansion(saved: [String: Bool], revealing selection: ScopedSessionID?) -> ProjectExpansion {
        var values = saved
        var revealed = false
        for repo in repositories {
            for branch in repo.branches where !branch.sessions.isEmpty {
                if !revealed, let selection, repo.domainID == selection.domainID,
                    branch.sessions.contains(where: { $0.scopedID == selection })
                {
                    values[repo.id] = true
                    if !branch.branch.isEmpty { values[branch.id] = true }
                    revealed = true
                } else if !branch.branch.isEmpty, values[branch.id] == nil {
                    values[branch.id] = branch.defaultExpanded
                }
            }
        }
        return ProjectExpansion(values: values, revealed: revealed)
    }
}

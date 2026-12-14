import Foundation

extension RepositoryGroup {
    public var hasOpenSessions: Bool { branches.contains { $0.sessions.contains { $0.archivedAt == nil } } }
    public func onSameDevice(as other: RepositoryGroup) -> Bool {
        domainID == other.domainID && deviceID == other.deviceID
    }
}

extension DomainModel {
    /// Home and the environment picker share the same tie-breaker while positions arrive.
    var orderedWorkspaces: [CoveWorkspace] {
        workspaces.values.sorted {
            ($0.device, $0.position ?? Int.max, $0.id) < ($1.device, $1.position ?? Int.max, $1.id)
        }
    }

    /// The workspaces subscription includes ordinary directories without a checkout.
    var projectHeaders: [RepositoryGroup] {
        orderedWorkspaces.map { workspace in
            RepositoryGroup(
                id: "\(id)::\(workspace.device)::\(workspace.id)", domainID: id,
                deviceID: workspace.device, deviceName: devices[workspace.device]?.name ?? workspace.device,
                workspaceID: workspace.id, repoName: workspace.projectName, branches: [])
        }
    }
}

extension MergedSessionTree {
    /// A partial preview moves only the listed projects to the front, in their requested order.
    public func projects(in order: [String]) -> [RepositoryGroup] {
        guard !order.isEmpty else { return repositories }
        var groups = byID
        let preview = order.compactMap { groups.removeValue(forKey: $0) }
        return preview + repositories.filter { groups[$0.id] != nil }
    }

    private var byID: [String: RepositoryGroup] {
        Dictionary(repositories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    func ordered(by headers: [RepositoryGroup]) -> Self {
        var groups = byID
        let ordered = headers.map { repo in groups.removeValue(forKey: repo.id) ?? repo }
        return Self(repositories: ordered + repositories.filter { groups[$0.id] != nil }, archived: archived)
    }
}

/// A move is expressed in the hub's coordinates: insert before the next project, nil for the end.
public struct ProjectMove: Equatable, Sendable {
    public let source: RepositoryGroup
    public let before: String?
    public let order: [String]

    /// The lifted row can move under the pointer as its neighbors make room.
    /// Read the slot from the rows on screen, then apply it to the list from drag start.
    public static func hover(
        original: [RepositoryGroup], preview: Self?, source: RepositoryGroup, hovered: RepositoryGroup,
        displayed: [RepositoryGroup]
    ) -> Self? {
        if hovered.id == source.id { return preview }
        guard source.onSameDevice(as: hovered),
            let slot = displayed.firstIndex(where: { $0.id == hovered.id }), original.indices.contains(slot)
        else { return nil }
        return Self(repos: original, source: source, target: original[slot])
    }

    public init?(repos: [RepositoryGroup], source: RepositoryGroup, target: RepositoryGroup) {
        guard source.onSameDevice(as: target), let start = repos.firstIndex(where: { $0.id == source.id }),
            let end = repos.firstIndex(where: { $0.id == target.id }), start != end
        else { return nil }
        var moved = repos
        moved.insert(moved.remove(at: start), at: end)
        self.source = source
        before = moved.dropFirst(end + 1).first(where: { source.onSameDevice(as: $0) })?.workspaceID
        order = moved.map(\.id)
    }
}

/// One home list presents the confirmation. A worktree notification may remove its
/// row before the request finishes, so replies apply only to the captured project ID.
public struct ProjectActions {
    public var confirming: RepositoryGroup?
    public private(set) var removing: Set<String> = []
    public var failures: [String: ProjectFailure] = [:]

    public init() {}

    public mutating func beginRemoval() -> RepositoryGroup? {
        guard let repo = confirming else { return nil }
        confirming = nil
        guard removing.insert(repo.id).inserted else { return nil }
        failures[repo.id] = nil
        return repo
    }

    public mutating func finishRemoval(_ repo: RepositoryGroup, failure: ProjectFailure?) {
        removing.remove(repo.id)
        failures[repo.id] = failure
    }
}

public struct ProjectFailure: Equatable, Sendable {
    public enum Action: Sendable { case move, remove }
    public let action: Action
    public enum Reason: Equatable, Sendable {
        case openSessions(Int)
        case offline
        case other
    }
    public let reason: Reason
    public let details: String

    init(_ error: Error, action: Action) {
        self.action = action
        if case CoveCallError.rpc(let rpc) = error {
            details = rpc.message
            if rpc.matches(.repoHasSessions), let count = rpc.data?.sessions {
                reason = .openSessions(count)
            } else {
                reason = rpc.matches(.hostUnreachable) ? .offline : .other
            }
        } else {
            details = error.localizedDescription
            reason = .offline
        }
    }
}

extension AppCoordinator {
    public func deviceAvailable(domainID: String, deviceID: String) -> Bool {
        guard let domain = appStore.domain(id: domainID), domain.isReachable else { return false }
        return domain.devices[deviceID]?.nodeOnline == true
    }

    /// List updates are authoritative. The watch may have delivered the removal before this reply.
    public func removeProject(_ repo: RepositoryGroup) async -> ProjectFailure? {
        guard let client = client(for: repo.domainID) else {
            return ProjectFailure(CoveCallError.notConnected, action: .remove)
        }
        do {
            _ = try await client.call(CoveOps.repoRemove, RepoRemoveParams(workspace: repo.workspaceID))
            return nil
        } catch {
            if case CoveCallError.rpc(let rpc) = error, rpc.matches(.notFound) {
                runtimes[repo.domainID]?.startRefetch(for: TopicKey(topic: .worktrees))
            }
            return ProjectFailure(error, action: .remove)
        }
    }

    public func moveProject(_ move: ProjectMove) async -> ProjectFailure? {
        guard let client = client(for: move.source.domainID) else {
            return ProjectFailure(CoveCallError.notConnected, action: .move)
        }
        do {
            _ = try await client.call(
                CoveOps.repoMove,
                RepoMoveParams(workspace: move.source.workspaceID, before: move.before))
            return nil
        } catch {
            return ProjectFailure(error, action: .move)
        }
    }
}

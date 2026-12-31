import Foundation

extension RepositoryGroup {
    var isTopicHome: Bool { branches.first?.sessions.first?.isTopicHome == true }

    public var hasOpenSessions: Bool { branches.contains { $0.sessions.contains { $0.archivedAt == nil } } }
}

extension DomainModel {
    func deviceAvailable(_ id: String, fallback: Bool = false) -> Bool {
        isReachable && (devices[id]?.nodeOnline ?? fallback)
    }

    /// Home and the environment picker share the same tie-breaker while positions arrive.
    var orderedWorkspaces: [CoveWorkspace] {
        workspaces.values.filter { $0.homeTopic == nil }.sorted {
            ($0.device, $0.position ?? Int.max, $0.id) < ($1.device, $1.position ?? Int.max, $1.id)
        }
    }

    /// What the session list reads from this domain: its devices with a node (and any a project names) in the hub's
    /// order (`device/list`, by id, so a rename moves nothing), and its projects in the hub's order with their
    /// primary checkout (design/components.md §1).
    var navigationSource: NavigationSource {
        let workspaces = orderedWorkspaces
        let named = Set(workspaces.map(\.device))
        let nodes = devices.values.filter { $0.node != nil || named.contains($0.id) }.sorted { $0.id < $1.id }
        var infos = nodes.map { device in
            NavigationSource.DeviceInfo(
                id: device.id, name: device.name,
                hardware: Hardware(name: device.name, platform: device.platform.rawValue, model: device.model),
                online: isReachable && device.nodeOnline)
        }
        for id in named.subtracting(nodes.map(\.id)).sorted() {
            infos.append(.init(id: id, name: id, hardware: .desktop, online: false))
        }
        let headers = Dictionary(projectHeaders.map { ($0.workspaceID, $0) }, uniquingKeysWith: { first, _ in first })
        let projects = workspaces.compactMap { workspace -> NavigationSource.ProjectInfo? in
            guard let header = headers[workspace.id] else { return nil }
            let primary = workspace.worktrees.first(where: \.main)
            return NavigationSource.ProjectInfo(
                header: header, primaryWorktreeID: primary?.id,
                primaryBranch: workspace.repo == nil ? nil : primary?.branch,
                path: primary?.path ?? workspace.path,
                worktreePaths: Dictionary(
                    workspace.worktrees.map { ($0.id, $0.path) }, uniquingKeysWith: { first, _ in first }))
        }
        return NavigationSource(id: id, name: record.name, devices: infos, projects: projects, topics: topicEntries)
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
    private var byID: [String: RepositoryGroup] {
        Dictionary(repositories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    func ordered(by headers: [RepositoryGroup]) -> Self {
        var groups = byID
        let ordered = headers.map { repo in groups.removeValue(forKey: repo.id) ?? repo }
        return Self(repositories: ordered + repositories.filter { groups[$0.id] != nil }, archived: archived)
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
    public enum Reason: Equatable, Sendable {
        case openSessions(Int)
        case offline
        case other
    }
    public let reason: Reason
    public let details: String

    init(_ error: Error) {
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
        appStore.domain(id: domainID)?.deviceAvailable(deviceID) == true
    }

    /// List updates are authoritative. The watch may have delivered the removal before this reply.
    public func removeProject(_ repo: RepositoryGroup) async -> ProjectFailure? {
        guard let client = client(for: repo.domainID) else {
            return ProjectFailure(CoveCallError.notConnected)
        }
        do {
            _ = try await client.call(CoveOps.repoRemove, RepoRemoveParams(workspace: repo.workspaceID))
            return nil
        } catch {
            if case CoveCallError.rpc(let rpc) = error, rpc.matches(.notFound) {
                runtimes[repo.domainID]?.startRefetch(for: TopicKey(topic: .worktrees))
            }
            return ProjectFailure(error)
        }
    }
}

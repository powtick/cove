import AgentBridgeKit
import Foundation

extension CoveWorkspace {
    var projectName: String { repo?.name ?? name }
}

extension Workspace {
    var projectName: String { repo?.name ?? name }
}

extension CoveSession {
    /// The session summary may name the checkout itself. A matching worktree identifies its owning project.
    var checkoutID: String? { worktree?.id ?? summary.workspace?.id }

    func location(matchedProjectID: String?) -> (workspaceID: String?, worktreeID: String?) {
        (matchedProjectID ?? summary.workspace?.id, matchedProjectID == nil ? worktree?.id : checkoutID)
    }
}

/// Minimal session projection needed to merge and group sessions across multiple domains (design/modules.md §1).
public struct SessionListEntry: Identifiable, Hashable, Sendable {
    public var id: ScopedSessionID { scopedID }

    public let scopedID: ScopedSessionID
    public let deviceID: String
    public let deviceName: String
    public let workspaceID: String
    public let worktreeID: String?
    public let isTopicHome: Bool
    public let repoName: String
    public let branch: String
    public let title: String
    public let titleSource: TitleSource?
    public let agent: String
    public let agentName: String
    /// The plain terminal this agent shares while active, in its own domain.
    public let shellSession: ScopedSessionID?
    /// The session that sent it out (`created_by`), nil for one a person or an automation opened.
    public let sender: ScopedSessionID?
    /// The topic it is in. One the domain does not list any more counts as none.
    public let topic: ScopedTopicID?
    /// The session that took over from it as the main one of its topic.
    public let replacedBy: ScopedSessionID?
    public var displayTitle: String { title.isEmpty ? agentName : title }
    public let dotState: SessionDotState
    /// The state is unknown because the device's node is offline while the hub answers (`dotState` is
    /// `.offline`); read as "Device offline" rather than "State unknown".
    public let deviceOffline: Bool
    /// RFC 3339 UTC timestamp when opened or resumed; active list sorts ascending by `(openedAt, sessionID)`.
    public let openedAt: String
    /// RFC 3339 UTC timestamp when archived (`nil` if active); archive sorts descending by `(archivedAt, sessionID)`.
    public let archivedAt: String?
    /// RFC 3339 UTC timestamp when the session entered its current state (used for row time and lead tie-breaking).
    public let since: String
    public let lastActivityAt: String
    /// Only topic cards request the preview. Streaming text stays out of navigation row equality.
    public let lastTurn: TurnPreview?

    public init(
        scopedID: ScopedSessionID,
        deviceID: String,
        deviceName: String,
        workspaceID: String,
        worktreeID: String? = nil,
        isTopicHome: Bool = false,
        repoName: String,
        branch: String,
        title: String,
        titleSource: TitleSource? = nil,
        agent: String,
        agentName: String? = nil,
        shellSession: String? = nil,
        sender: String? = nil,
        topic: String? = nil,
        replacedBy: String? = nil,
        dotState: SessionDotState,
        deviceOffline: Bool = false,
        openedAt: String,
        archivedAt: String? = nil,
        since: String? = nil,
        lastActivityAt: String, lastTurn: TurnPreview? = nil
    ) {
        self.scopedID = scopedID
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.workspaceID = workspaceID
        self.worktreeID = worktreeID
        self.isTopicHome = isTopicHome
        self.repoName = repoName
        self.branch = branch
        self.title = title
        self.titleSource = titleSource
        self.agent = agent
        self.agentName = AgentDisplay.name(for: agent, reported: agentName)
        let beside = { ScopedSessionID(domainID: scopedID.domainID, sessionID: $0) }
        self.shellSession = shellSession.map(beside)
        self.sender = sender.map(beside)
        self.topic = topic.map { ScopedTopicID(domainID: scopedID.domainID, topicID: $0) }
        self.replacedBy = replacedBy.map(beside)
        self.dotState = dotState
        self.deviceOffline = deviceOffline
        self.openedAt = openedAt
        self.archivedAt = archivedAt
        self.since = since ?? lastActivityAt
        self.lastActivityAt = lastActivityAt
        self.lastTurn = lastTurn
    }

    /// Projects a generated ``CoveSession`` into a ``SessionListEntry`` for multi-domain tree grouping.
    public init(
        domainID: String,
        session: CoveSession,
        deviceName: String,
        domainReachable: Bool,
        deviceOnline: Bool,
        matchedWorktree: WorktreeListEntry? = nil, homeName: String? = nil, includingTurn: Bool = false
    ) {
        let location = session.location(matchedProjectID: matchedWorktree?.workspaceID)
        var sender: String?
        if case .agent(let session) = session.createdBy { sender = session }
        let workspace = session.summary.workspace
        let branch = session.worktree?.branch ?? matchedWorktree?.branch ?? workspace?.branch ?? ""
        let dotState = SessionStatusRules.dotState(
            for: session,
            domainReachable: domainReachable,
            deviceOnline: deviceOnline
        )
        self.init(
            scopedID: ScopedSessionID(domainID: domainID, sessionID: session.summary.id),
            deviceID: session.device,
            deviceName: deviceName,
            workspaceID: location.workspaceID ?? session.worktree?.id ?? session.device,
            worktreeID: location.worktreeID,
            isTopicHome: session.homeTopic != nil,
            repoName: session.homeTopic == nil
                ? (matchedWorktree?.repoName ?? workspace?.projectName ?? deviceName)
                : (homeName ?? session.homeName ?? NSLocalizedString("Main Repository", comment: "")),
            branch: session.homeTopic == nil ? branch : "",
            title: session.summary.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
            titleSource: session.summary.titleSource,
            agent: session.summary.agent.id,
            agentName: session.summary.agent.name ?? session.summary.agent.id,
            shellSession: session.summary.ext?["_cove"]?["shell_session"]?.stringValue,
            sender: sender,
            topic: session.topic,
            replacedBy: session.replacedBy,
            dotState: dotState,
            deviceOffline: dotState == .offline && domainReachable,
            openedAt: session.openedAt.rawValue,
            archivedAt: session.archivedAt?.rawValue,
            since: session.summary.state.since.rawValue,
            lastActivityAt: session.summary.lastActivityAt.rawValue,
            lastTurn: includingTurn ? session.summary.lastTurn : nil
        )
    }

    public func spokenLabel(title: String? = nil, state: String) -> String {
        let displayTitle = title ?? self.displayTitle
        if displayTitle == agentName {
            return String(format: NSLocalizedString("%@, %@", comment: "Session title and status"), displayTitle, state)
        }
        return String(
            format: NSLocalizedString("%@, %@, %@", comment: "Session title, agent and status"),
            displayTitle, agentName, state
        )
    }

    /// Whether this session matches a case-insensitive search query across title, repo, branch, and device.
    public func matches(query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        return title.localizedCaseInsensitiveContains(trimmed)
            || repoName.localizedCaseInsensitiveContains(trimmed)
            || branch.localizedCaseInsensitiveContains(trimmed)
            || deviceName.localizedCaseInsensitiveContains(trimmed)
            || agentName.localizedCaseInsensitiveContains(trimmed)
    }
}

extension SessionListEntry {
    /// Only conversations contribute to the status of a folded row (components §1).
    public var hasChat: Bool { !SessionWorkspaceService.legacyTerminalAgent(agent) }

    /// The repository it is in, as ``RepositoryGroup/id``.
    var repositoryID: String { "\(scopedID.domainID)::\(deviceID)::\(workspaceID)" }
}

extension Array where Element == SessionListEntry {
    /// The most urgent conversation, ties broken by most recent `since` DESC, then session ID ASC: what a folded row
    /// shows at its end (components §1).
    public var leadSession: SessionListEntry? {
        lazy.filter { $0.hasChat && $0.archivedAt == nil }.max { lhs, rhs in
            if lhs.dotState.urgencyRank != rhs.dotState.urgencyRank {
                return lhs.dotState.urgencyRank < rhs.dotState.urgencyRank
            }
            if lhs.since != rhs.since {
                return lhs.since < rhs.since
            }
            return lhs.scopedID.sessionID > rhs.scopedID.sessionID
        }
    }
}

/// Checkout metadata for matching sessions to their project and branch.
public struct WorktreeListEntry: Hashable, Sendable {
    public let domainID: String
    public let deviceID: String
    public let deviceName: String
    public let workspaceID: String
    public let repoName: String
    public let worktreeID: String
    public let branch: String
    public let path: String

    public init(
        domainID: String,
        deviceID: String,
        deviceName: String,
        workspaceID: String,
        repoName: String,
        worktreeID: String,
        branch: String,
        path: String = ""
    ) {
        self.domainID = domainID
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.workspaceID = workspaceID
        self.repoName = repoName
        self.worktreeID = worktreeID
        self.branch = branch
        self.path = path
    }

    /// Projects all worktrees of a generated ``CoveWorkspace`` into ``WorktreeListEntry`` items.
    public static func entries(
        domainID: String,
        workspace: CoveWorkspace,
        deviceName: String
    ) -> [WorktreeListEntry] {
        let repoName = workspace.projectName
        return workspace.worktrees.map { worktree in
            WorktreeListEntry(
                domainID: domainID,
                deviceID: workspace.device,
                deviceName: deviceName,
                workspaceID: workspace.id,
                repoName: repoName,
                worktreeID: worktree.id,
                branch: worktree.branch ?? worktree.name,
                path: worktree.path
            )
        }
    }
}

/// One branch/worktree row inside a repository group.
public struct BranchGroup: Identifiable, Hashable, Sendable {
    public let id: String
    public let domainID: String
    public let deviceID: String
    public let workspaceID: String
    public let worktreeID: String?
    public let branch: String
    public let sessions: [SessionListEntry]

    /// Most urgent session in this branch (`design/usecases/session-list.json` `lead_session_id`).
    public var leadSession: SessionListEntry? { sessions.leadSession }

    public init(
        id: String,
        domainID: String,
        deviceID: String,
        workspaceID: String,
        worktreeID: String?,
        branch: String,
        sessions: [SessionListEntry]
    ) {
        self.id = id
        self.domainID = domainID
        self.deviceID = deviceID
        self.workspaceID = workspaceID
        self.worktreeID = worktreeID
        self.branch = branch
        self.sessions = sessions
    }
}

/// Top-level repository group (per domain + device + workspace; same repo across two domains never merges).
public struct RepositoryGroup: Identifiable, Hashable, Sendable {
    public let id: String
    public let domainID: String
    public let deviceID: String
    public let deviceName: String
    public let workspaceID: String
    public let repoName: String
    public let branches: [BranchGroup]

    public init(
        id: String,
        domainID: String,
        deviceID: String,
        deviceName: String,
        workspaceID: String,
        repoName: String,
        branches: [BranchGroup]
    ) {
        self.id = id
        self.domainID = domainID
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.workspaceID = workspaceID
        self.repoName = repoName
        self.branches = branches
    }
}

/// Complete merged home-screen tree: active repository groups plus archived sessions.
public struct MergedSessionTree: Hashable, Sendable {
    public let repositories: [RepositoryGroup]
    public let archived: [SessionListEntry]

    public init(repositories: [RepositoryGroup], archived: [SessionListEntry]) {
        self.repositories = repositories
        self.archived = archived
    }

    /// Filters active sessions and archived sessions in place while preserving the repository → branch tree.
    public func filtered(query: String) -> MergedSessionTree {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return self }

        let filteredRepos = repositories.compactMap { repo -> RepositoryGroup? in
            let filteredBranches = repo.branches.compactMap { branch -> BranchGroup? in
                let matched = branch.sessions.filter { $0.matches(query: trimmed) }
                guard !matched.isEmpty else { return nil }
                return BranchGroup(
                    id: branch.id,
                    domainID: branch.domainID,
                    deviceID: branch.deviceID,
                    workspaceID: branch.workspaceID,
                    worktreeID: branch.worktreeID,
                    branch: branch.branch,
                    sessions: matched
                )
            }
            guard !filteredBranches.isEmpty || repo.repoName.localizedCaseInsensitiveContains(trimmed) else {
                return nil
            }
            return RepositoryGroup(
                id: repo.id,
                domainID: repo.domainID,
                deviceID: repo.deviceID,
                deviceName: repo.deviceName,
                workspaceID: repo.workspaceID,
                repoName: repo.repoName,
                branches: filteredBranches
            )
        }

        let filteredArchived = archived.filter { $0.matches(query: trimmed) }
        return MergedSessionTree(repositories: filteredRepos, archived: filteredArchived)
    }
}

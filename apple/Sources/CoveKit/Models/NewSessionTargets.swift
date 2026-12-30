import Foundation

/// A checkout the new-session page can start in: a project's main checkout or one of its worktrees
/// (`design/components.md` §11).
public struct NewSessionCheckout: Identifiable, Hashable, Sendable {
    public let id: String
    /// The worktree's directory name.
    public let name: String
    public let branch: String?
    public var displayBranch: String { branch ?? name }
    public let path: String
    public let isMain: Bool
    /// A session runs in it: the `run` dot after its name.
    public let running: Bool

    public init(id: String, name: String, branch: String?, path: String, isMain: Bool, running: Bool) {
        self.id = id
        self.name = name
        self.branch = branch
        self.path = path
        self.isMain = isMain
        self.running = running
    }

    public init(worktree: Worktree) {
        self.init(
            id: worktree.id,
            name: worktree.name,
            branch: worktree.branch,
            path: worktree.path,
            isMain: worktree.main,
            running: worktree.liveSessions > 0
        )
    }
}

/// A project imported on a device: a git repository with its checkouts, or a plain directory.
public struct NewSessionProject: Identifiable, Hashable, Sendable {
    public let id: String
    public let deviceID: String
    public let name: String
    public let path: String
    public let isGit: Bool
    /// Where its new worktrees go (`${worktreesDir}/${name}`); git projects only.
    public let worktreesDir: String?
    /// The main checkout first, then the other worktrees in the hub's order.
    public let checkouts: [NewSessionCheckout]

    public init(
        id: String,
        deviceID: String,
        name: String,
        path: String,
        isGit: Bool,
        worktreesDir: String?,
        checkouts: [NewSessionCheckout]
    ) {
        self.id = id
        self.deviceID = deviceID
        self.name = name
        self.path = path
        self.isGit = isGit
        self.worktreesDir = worktreesDir
        self.checkouts = checkouts.filter(\.isMain) + checkouts.filter { !$0.isMain }
    }

    public init(workspace: CoveWorkspace) {
        self.init(
            id: workspace.id,
            deviceID: workspace.device,
            name: workspace.projectName,
            path: workspace.path,
            isGit: workspace.kind == .git,
            worktreesDir: workspace.worktreesDir,
            checkouts: workspace.worktrees.map(NewSessionCheckout.init(worktree:))
        )
    }

    public var mainCheckout: NewSessionCheckout? {
        checkouts.first(where: \.isMain)
    }

    /// The worktrees other than the main checkout.
    public var worktrees: [NewSessionCheckout] {
        checkouts.filter { !$0.isMain }
    }

    public func checkout(id: String) -> NewSessionCheckout? {
        checkouts.first { $0.id == id }
    }
}

/// A worktree the session makes as it starts (flows §6): its name and the branch it gets.
public struct FreshWorktree: Hashable, Sendable {
    public enum Branch: Hashable, Sendable {
        /// A new branch off `base` (the repository's current branch when nil).
        case new(String, base: String?)
        /// A local branch, or a remote one (`origin/x`) checked out as a local branch tracking it.
        case existing(String)
    }

    public let name: String
    public let branch: Branch

    public init(name: String, branch: Branch) {
        self.name = name
        self.branch = branch
    }
}

/// Where on a device the session starts.
public enum NewSessionPlace: Hashable, Sendable {
    /// The device has no projects yet.
    case nowhere
    /// The hub chooses the topic directory when starting the main session.
    case topicHome
    case checkout(projectID: String, worktreeID: String)
    /// A plain directory project (or a repository the hub lists no checkout for).
    case directory(projectID: String)
    case fresh(projectID: String, FreshWorktree)

    public var projectID: String? {
        switch self {
        case .nowhere, .topicHome: nil
        case .checkout(let projectID, _), .directory(let projectID), .fresh(let projectID, _): projectID
        }
    }
}

/// The one target of the page: what the target bar shows is what `session/create` gets.
public struct NewSessionTarget: Hashable, Sendable {
    public let domainID: String
    public let deviceID: String
    public let place: NewSessionPlace

    public init(domainID: String, deviceID: String, place: NewSessionPlace) {
        self.domainID = domainID
        self.deviceID = deviceID
        self.place = place
    }
}

/// Where the page was opened from (components §11 defaults).
public enum NewSessionEntry: Hashable, Sendable {
    /// The home list's New Session.
    case home
    /// A branch row's New Session: that worktree, or the project's main checkout when the row has none.
    case branch(domainID: String, deviceID: String, workspaceID: String, worktreeID: String?)
    /// A session's New Session Here.
    case session(ScopedSessionID)
}

/// A session the page takes its defaults from: its place and its agent.
public struct NewSessionSource: Hashable, Sendable {
    public let domainID: String
    public let deviceID: String
    public let workspaceID: String?
    public let worktreeID: String?
    public let agent: String

    public init(domainID: String, deviceID: String, workspaceID: String?, worktreeID: String?, agent: String) {
        self.domainID = domainID
        self.deviceID = deviceID
        self.workspaceID = workspaceID
        self.worktreeID = worktreeID
        self.agent = agent
    }
}

/// A branch offered by the new-worktree form, from `repo/branches`.
public struct NewSessionBranch: Identifiable, Hashable, Sendable {
    public var id: String { name }
    /// A local name, or `<remote>/<branch>` for a remote one.
    public let name: String
    public let isRemote: Bool
    /// The name of the checkout it is checked out in.
    public let checkedOutIn: String?

    public init(name: String, isRemote: Bool, checkedOutIn: String?) {
        self.name = name
        self.isRemote = isRemote
        self.checkedOutIn = checkedOutIn
    }
}

/// One domain as the new-session page sees it: its devices with nodes and their projects, in the hub's order.
public struct NewSessionWorld: Sendable {
    public let domainID: String
    /// Devices with a node, by name, so the sheet's pills keep their places as devices come and go.
    public let devices: [NewSessionDeviceOption]
    public let projects: [NewSessionProject]
    /// Whether the hub has listed projects yet: until then no device reads as having none.
    public let projectsLoaded: Bool

    public init(
        domainID: String,
        devices: [NewSessionDeviceOption],
        projects: [NewSessionProject],
        projectsLoaded: Bool
    ) {
        self.domainID = domainID
        self.devices = devices
        self.projects = projects
        self.projectsLoaded = projectsLoaded
    }

    @MainActor
    public init(domain: DomainModel) {
        self.init(
            domainID: domain.id,
            devices: SessionWorkspaceService.deviceOptions(in: domain)
                .sorted { $0.deviceName.localizedStandardCompare($1.deviceName) == .orderedAscending },
            projects: domain.orderedWorkspaces.map(NewSessionProject.init),
            projectsLoaded: domain.hasWorktreeCursor || !domain.workspaces.isEmpty
        )
    }

    public func device(_ id: String) -> NewSessionDeviceOption? {
        devices.first { $0.deviceID == id }
    }

    func machineName(for deviceID: String) -> String {
        device(deviceID)?.deviceName ?? deviceID
    }

    public func project(_ id: String) -> NewSessionProject? {
        projects.first { $0.id == id }
    }

    public func projects(on deviceID: String) -> [NewSessionProject] {
        projects.filter { $0.deviceID == deviceID }
    }
}

/// A flat environment search result. Labels can coincide, but project and checkout IDs never merge.
public struct EnvironmentMatch: Identifiable, Hashable, Sendable {
    public let id: NewSessionPlace
    public let title: String
    public let detail: String?
    public let running: Bool
}

extension NewSessionWorld {
    public func search(on deviceID: String, query: String) -> [EnvironmentMatch] {
        func matches(_ value: String) -> Bool { value.localizedCaseInsensitiveContains(query) }
        var results = [EnvironmentMatch]()
        for project in projects(on: deviceID) {
            let all = matches(project.name)
            if !project.isGit && all {
                results.append(
                    EnvironmentMatch(
                        id: .directory(projectID: project.id), title: project.name, detail: nil, running: false))
            }
            for checkout in project.checkouts where all || matches(checkout.name) || matches(checkout.branch ?? "") {
                let name = checkout.isMain ? checkout.displayBranch : checkout.name
                results.append(
                    EnvironmentMatch(
                        id: .checkout(projectID: project.id, worktreeID: checkout.id),
                        title: "\(project.name) · \(name)", detail: checkout.isMain ? nil : checkout.branch,
                        running: checkout.running))
            }
        }
        return results
    }
}

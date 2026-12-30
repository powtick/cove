import AgentBridgeKit
import Foundation

/// What the target bar reads (components §11): device, project and branch. No project when the device has none (the
/// bar writes Folder); no last part for a main checkout or a plain directory.
public struct NewSessionTargetLabel: Hashable, Sendable {
    public enum Last: Hashable, Sendable {
        case branch(String)
        case fresh(name: String)
    }

    public let device: String
    public let project: String?
    public let last: Last?

    public init(device: String, project: String?, last: Last?) {
        self.device = device
        self.project = project
        self.last = last
    }
}

/// The name the middle sentence asks about and where it is (the bubble's device name and full path).
public struct NewSessionPlaceName: Hashable, Sendable {
    public let name: String
    public let path: String?

    public init(name: String, path: String?) {
        self.name = name
        self.path = path
    }
}

/// Why the page cannot start, said once under the box, the first that applies (components §11 unavailable targets).
public enum NewSessionUnavailableReason: Hashable, Sendable {
    case homeAway
    case noProjects(machine: String)
    case notInstalled(machine: String, agent: String)
}

/// The new-session page's choices as pure functions over one domain (components §11, `design/fixtures/targets.js`).
public enum NewSessionRules {
    // MARK: Targets

    /// The place a project starts at: its main checkout, or the directory itself.
    public static func mainPlace(of project: NewSessionProject) -> NewSessionPlace {
        if project.isGit, let main = project.mainCheckout {
            return .checkout(projectID: project.id, worktreeID: main.id)
        }
        return .directory(projectID: project.id)
    }

    /// A device's default: its first project's main checkout, or nowhere while it has none.
    public static func deviceTarget(_ world: NewSessionWorld, deviceID: String) -> NewSessionTarget {
        let place = world.projects(on: deviceID).first.map(mainPlace(of:)) ?? .nowhere
        return NewSessionTarget(domainID: world.domainID, deviceID: deviceID, place: place)
    }

    /// With no session to start from: the first device online (else the first), at its first project.
    private static func firstTarget(_ world: NewSessionWorld) -> NewSessionTarget? {
        guard let device = world.devices.first(where: \.online) ?? world.devices.first else { return nil }
        return deviceTarget(world, deviceID: device.deviceID)
    }

    /// A checkout of a project on a device; a checkout the hub no longer lists falls back to the main one, and a
    /// project it no longer lists to the device's default.
    public static func target(
        _ world: NewSessionWorld,
        deviceID: String,
        workspaceID: String,
        worktreeID: String?
    ) -> NewSessionTarget {
        guard let project = world.project(workspaceID), project.deviceID == deviceID else {
            return deviceTarget(world, deviceID: deviceID)
        }
        let place: NewSessionPlace =
            if project.isGit, let worktreeID, project.checkout(id: worktreeID) != nil {
                .checkout(projectID: project.id, worktreeID: worktreeID)
            } else {
                mainPlace(of: project)
            }
        return NewSessionTarget(domainID: world.domainID, deviceID: deviceID, place: place)
    }

    /// Where the page starts (§11 defaults): the branch it came from, the session it came from, else the session last
    /// looked at or the top of the list (`source`), else the first device. A device out of reach stays.
    public static func startTarget(
        _ world: NewSessionWorld,
        entry: NewSessionEntry,
        source: NewSessionSource?
    ) -> NewSessionTarget? {
        if case .branch(_, let deviceID, let workspaceID, let worktreeID) = entry {
            return target(world, deviceID: deviceID, workspaceID: workspaceID, worktreeID: worktreeID)
        }
        if let source {
            guard let workspaceID = source.workspaceID else { return deviceTarget(world, deviceID: source.deviceID) }
            return target(world, deviceID: source.deviceID, workspaceID: workspaceID, worktreeID: source.worktreeID)
        }
        return firstTarget(world)
    }

    // MARK: Agents

    /// The agents the phone can start: terminal-only ones are left out (the phone makes no terminal sessions).
    public static func chatAgents(on device: NewSessionDeviceOption?) -> [NewSessionAgentOption] {
        device?.agents.filter { !$0.isTerminalOnly } ?? []
    }

    public static func pickerAgents(on device: NewSessionDeviceOption?) -> [NewSessionAgentOption] {
        chatAgents(on: device).filter(\.installed)
    }

    /// A device's own default: its first installed chat agent in picker order.
    public static func deviceAgent(on device: NewSessionDeviceOption?) -> NewSessionAgentOption? {
        let agents = chatAgents(on: device)
        return agents.first(where: \.installed) ?? agents.first
    }

    /// The agent the page starts with: the session's own when it came from one (a terminal session's falls back),
    /// else the one last used, even where it is not installed (the reason line says so); else the device's own.
    public static func startAgent(
        on device: NewSessionDeviceOption?,
        sessionAgent: String?,
        lastAgent: String?
    ) -> NewSessionAgentOption? {
        let agents = chatAgents(on: device)
        for id in [sessionAgent, lastAgent].compactMap(\.self) {
            if let agent = agents.first(where: { $0.id == id }) { return agent }
        }
        return deviceAgent(on: device)
    }

    /// Only the model menu can supply a model or an effort.
    static func launchSettings(_ options: [SessionConfigOption], picks: [String: String]) -> [String: String] {
        var settings: [String: String] = [:]
        for option in options where option.settable && option.category != .model && option.category != .effort {
            let picked = option.choices.first { $0.value == picks[option.id] }
            settings[option.id] = picked?.value ?? option.value
        }
        return settings
    }

    // MARK: Labels

    public static func label(_ world: NewSessionWorld, target: NewSessionTarget) -> NewSessionTargetLabel {
        let device = world.machineName(for: target.deviceID)
        let project = target.place.projectID.flatMap(world.project)
        switch target.place {
        case .nowhere, .topicHome:
            return NewSessionTargetLabel(device: device, project: nil, last: nil)
        case .directory:
            return NewSessionTargetLabel(device: device, project: project?.name, last: nil)
        case .checkout(_, let worktreeID):
            let checkout = project?.checkout(id: worktreeID)
            let last = checkout.flatMap { $0.isMain ? nil : NewSessionTargetLabel.Last.branch($0.displayBranch) }
            return NewSessionTargetLabel(device: device, project: project?.name, last: last)
        case .fresh(_, let fresh):
            return NewSessionTargetLabel(device: device, project: project?.name, last: .fresh(name: fresh.name))
        }
    }

    /// What the sentence names: a main checkout or a plain directory by the project's name, another worktree by
    /// its directory's name, a new worktree by its own name and where it will be made. Nothing while nowhere.
    public static func placeName(_ world: NewSessionWorld, target: NewSessionTarget) -> NewSessionPlaceName? {
        guard let project = target.place.projectID.flatMap(world.project) else { return nil }
        switch target.place {
        case .nowhere, .topicHome:
            return nil
        case .directory:
            return NewSessionPlaceName(name: project.name, path: project.path)
        case .checkout(_, let worktreeID):
            guard let checkout = project.checkout(id: worktreeID) else {
                return NewSessionPlaceName(name: project.name, path: project.path)
            }
            return NewSessionPlaceName(name: checkout.isMain ? project.name : checkout.name, path: checkout.path)
        case .fresh(_, let fresh):
            let platform = world.device(target.deviceID)?.platform ?? .linux
            return NewSessionPlaceName(name: fresh.name, path: freshPath(project, name: fresh.name, platform: platform))
        }
    }

    /// Where a new worktree will be: `${worktrees_dir}/${name}` (or `\` on Windows, api.md `Workspace`).
    public static func freshPath(
        _ project: NewSessionProject,
        name: String,
        platform: Device.Platform = .linux
    ) -> String? {
        project.worktreesDir.map { dir in
            if name.isEmpty {
                let sep = DevicePath.isWindows(platform) ? "\\" : "/"
                return dir.hasSuffix(sep) ? dir : dir + sep
            }
            return DevicePath.join(dir, name, platform: platform)
        }
    }

    // MARK: Creating

    /// The `place` of `session/create` for a target; nil while it has none.
    public static func createPlace(_ place: NewSessionPlace) -> Place? {
        switch place {
        case .nowhere, .topicHome:
            return nil
        case .checkout(_, let worktreeID):
            return .worktree(worktreeID)
        case .directory(let projectID):
            return .workspace(projectID)
        case .fresh(let projectID, let fresh):
            let branch: WorktreeBranch =
                switch fresh.branch {
                case .new(let name, let base): .newBranch(NewBranch(new: name, base: base))
                case .existing(let name): .existingBranch(ExistingBranch(existing: name))
                }
            return .newWorktree(NewWorktree(workspace: projectID, name: fresh.name, branch: branch))
        }
    }

    /// The reason line: no project on the device, else the agent not installed there.
    public static func unavailableReason(
        _ world: NewSessionWorld,
        target: NewSessionTarget,
        agent: NewSessionAgentOption?
    ) -> NewSessionUnavailableReason? {
        let machine = world.machineName(for: target.deviceID)
        if target.place == .nowhere {
            return world.projectsLoaded ? .noProjects(machine: machine) : nil
        }
        if let agent, !agent.installed {
            return .notInstalled(machine: machine, agent: agent.name)
        }
        return nil
    }

    // MARK: Branches

    /// `repo/branches` items as the form lists them: local ones, then remote ones, each with the checkout it is in.
    public static func branches(
        _ items: [RepoBranch],
        in project: NewSessionProject
    ) -> (local: [NewSessionBranch], remote: [NewSessionBranch]) {
        let all = items.map { item in
            NewSessionBranch(
                name: item.name,
                isRemote: item.remote != nil,
                checkedOutIn: item.worktree.map { project.checkout(id: $0)?.name ?? $0 }
            )
        }
        return (all.filter { !$0.isRemote }, all.filter(\.isRemote))
    }
}

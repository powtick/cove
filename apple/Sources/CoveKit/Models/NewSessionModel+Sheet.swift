import Foundation

/// One level of a device's folders for Import Project (`fs/browse`): sub-folders, git repositories marked, and the
/// ones already imported (the hub names their project) marked too.
public struct ImportFolderPage: Hashable, Sendable {
    public let path: String
    public let platform: Device.Platform
    public var title: String { SessionPath.name(path, platform: platform) }

    /// The folder itself is already a project.
    public let imported: Bool
    public let folders: [DirectoryEntryItem]
    public let next: String?
    public let drives: [DirectoryEntryItem]

    public init(
        path: String,
        platform: Device.Platform = .linux,
        imported: Bool,
        folders: [DirectoryEntryItem],
        next: String?,
        drives: [DirectoryEntryItem] = []
    ) {
        self.path = path
        self.platform = platform
        self.imported = imported
        self.folders = folders
        self.next = next
        self.drives = platform == .windows ? drives : []
    }

    /// Validate the single name before joining. A slash must never silently choose another parent. A keyboard can leave a
    /// space at either end.
    public func projectPath(named typed: String) -> String? {
        let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != ".", name != "..",
            !name.contains("/"), !name.contains("\\"), !name.contains("\0")
        else { return nil }
        if platform == .windows {
            guard name.rangeOfCharacter(from: CharacterSet(charactersIn: "<>:\"|?*")) == nil,
                !name.hasSuffix("."),
                name.range(of: #"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)"#, options: .regularExpression) == nil
            else { return nil }
        }
        return DevicePath.join(path, name, platform: platform)
    }
}

/// The Choose Environment sheet's calls: branches for the new-worktree form, folders and importing for Import Project.
extension NewSessionModel {
    /// A new-worktree form for a project, with a fresh name it does not have yet.
    public func newWorktreeForm(for project: NewSessionProject, branches: [NewSessionBranch]) -> NewWorktreeForm? {
        guard let target else { return nil }
        return NewWorktreeForm(
            project: project, target: target, name: nextWorktreeName(for: project, branches: branches))
    }

    public func nextWorktreeName(
        for project: NewSessionProject, branches: [NewSessionBranch], excluding current: String? = nil
    ) -> String {
        var taken = WorktreeNameRules.takenNames(in: project, branches: branches)
        if let current { taken.insert(current) }
        return WorktreeNameRules.freshName(taken: taken, pickIndex: pickNameIndex) ?? current ?? ""
    }

    /// Every branch of a project (`repo/branches`, page after page): local ones, then remote ones.
    public func branches(of project: NewSessionProject) async throws -> (
        local: [NewSessionBranch], remote: [NewSessionBranch]
    ) {
        guard let domainID = target?.domainID, let client = coordinator?.client(for: domainID) else {
            throw CoveCallError.notConnected
        }
        let items = try await SessionWorkspaceService.repoBranches(client: client, workspaceID: project.id)
        return NewSessionRules.branches(items, in: project)
    }

    /// One page of a device's folders, from its home when `path` is nil.
    public func folders(deviceID: String, path: String?, after: String? = nil) async throws -> ImportFolderPage {
        guard let coordinator, let domainID = target?.domainID else { throw CoveCallError.notConnected }
        return try await coordinator.browseDirectories(
            domainID: domainID, deviceID: deviceID, path: path, after: after)
    }

    /// Imports a folder on the target's device (`repo/add`) and makes it the target: a repository at its main
    /// checkout, a plain folder as itself. Returns what went wrong, for the import page to say.
    public func importProject(path: String, create: Bool = false, onChosen: ((NewSessionProject) -> Void)? = nil) async
        -> SessionFailure?
    {
        guard !Task.isCancelled, let coordinator, let target else { return nil }
        do {
            let workspace = try await coordinator.addRepository(
                domainID: target.domainID, deviceID: target.deviceID, path: path, create: create)
            guard !Task.isCancelled, self.target?.domainID == target.domainID,
                self.target?.deviceID == target.deviceID
            else { return nil }
            guard workspace.homeTopic == nil else {
                return SessionFailure(action: .importProject, reason: .forbidden)
            }
            let project = NewSessionProject(workspace: workspace)
            choose(NewSessionRules.mainPlace(of: project))
            onChosen?(project)
            return nil
        } catch {
            return SessionFailure(action: .importProject, error: error, machine: machineName(for: target.deviceID))
        }
    }
}

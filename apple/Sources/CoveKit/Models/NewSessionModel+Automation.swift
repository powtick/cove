import Foundation

/// An automation's dialog has the page's own box on a model of its own (`design/modules.md` §2): saved with the
/// automation instead of sent.
extension NewSessionModel {
    /// What a person can change in the box.
    struct Written: Equatable {
        let text: String
        let attachments: [String]
        let device: String?
        let place: NewSessionPlace?
        let picks: [String: String]
        let model: ModelSelection?
        let agent: String?

        /// The same agent with the same settings on the same device, wherever it works and whatever it is told.
        func starts(as other: Written) -> Bool {
            (device, picks, model, agent) == (other.device, other.picks, other.model, other.agent)
        }
    }

    var written: Written {
        let chosen: String? = if case .chosen(let id) = agentPick { id } else { nil }
        return Written(
            text: draftText, attachments: attachments.map(\.id), device: pickedDeviceID, place: pickedPlace,
            picks: picks, model: modelMenu.selection ?? savedModel, agent: chosen)
    }

    /// Starts over with an automation's message, on the domain's first device within reach or as `launch` was saved.
    /// Nothing of the page's own draft comes along.
    func start(in domainID: String, prompt: String, files: [TaskFile], launch: TaskAction.Create? = nil) {
        draftRestored = true
        reset()
        self.domainID = domainID
        sourceSessionID = nil
        entry = .home
        draftText = prompt
        attachments = files.map { file in
            DraftAttachmentItem(
                id: file.ref, name: file.name, mime: "", sizeBytes: 0, isImage: file.isImage, data: Data(),
                state: .uploaded(ref: file.ref, partKind: file.isImage ? .image : .attachment))
        }
        guard let launch else { return }
        pickedDeviceID = launch.device
        pickedPlace =
            launch.worktree.map { .checkout(projectID: launch.workspace, worktreeID: $0) }
            ?? .directory(projectID: launch.workspace)
        agentPick = .chosen(launch.agent)
        savedAgent = launch.agent
        picks = launch.config
        savedModel = launch.config["model"].map {
            ModelSelection(service: launch.service, model: $0, effort: launch.config["effort"])
        }
    }

    var taskFiles: [TaskFile] {
        modelAttachments.compactMap { item in
            guard case .uploaded(let ref, let kind) = item.state else { return nil }
            return TaskFile(ref: ref, name: item.name, isImage: kind == .image)
        }
    }

    /// `action` moved to where the box points now; nil while that is nowhere.
    func place(_ action: TaskAction.Create, own: Bool) -> TaskAction.Create? {
        guard let target, let projectID = target.place.projectID, world?.project(projectID) != nil else { return nil }
        var moved = action
        let worktree: String? = if case .checkout(_, let id) = target.place, !own { id } else { nil }
        if (action.device, action.workspace) != (target.deviceID, projectID) || action.worktree != worktree {
            moved.subdir = nil
        }
        moved.device = target.deviceID
        moved.workspace = projectID
        moved.worktree = worktree
        moved.newWorktree = own
        return moved
    }

    /// What each run opens; nil while there is no folder, no agent, or its menu is on its way.
    func launchAction(own: Bool) -> TaskAction.Create? {
        guard let agent, let target, !modelMenu.loading, agent.installed || agent.id == savedAgent else { return nil }
        // Until the device's settings are here, what was saved stays as it is.
        let settings =
            agent.launchConfig.isEmpty ? picks : NewSessionRules.launchSettings(agent.launchConfig, picks: picks)
        let model = selectedModel ?? savedModel
        return place(
            TaskAction.Create(
                device: target.deviceID, agent: agent.id, workspace: "", newWorktree: own, service: model?.service,
                config: model?.applying(to: settings) ?? settings, prompt: draftText,
                attachments: taskFiles.map(\.launched)),
            own: own)
    }
}

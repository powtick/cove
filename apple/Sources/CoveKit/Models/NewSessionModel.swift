import AgentBridgeKit
import Foundation
import Observation

/// The new-session page (`design/components.md` §11): one target, one agent with its launch settings, the draft,
/// and one `session/create`. The coordinator keeps it, so leaving the page and coming back keeps what was written.
@MainActor
@Observable
public final class NewSessionModel: AttachmentComposer {
    private enum AgentPick: Hashable {
        /// From where the page was opened: the session's agent, else the last used one.
        case start
        /// The device's own first installed agent (after switching device).
        case device
        case chosen(String)
    }

    @ObservationIgnored weak var coordinator: AppCoordinator?
    private let store: AppStore

    private var entry: NewSessionEntry = .home
    private var domainID: String?
    private var sourceSessionID: ScopedSessionID?
    private var pickedDeviceID: String?
    private var pickedPlace: NewSessionPlace?
    private var agentPick: AgentPick = .start
    public let modelMenu = ModelMenu()
    private var picks: [String: String] = [:]
    /// The model a saved automation runs with, until another is picked.
    private var savedModel: ModelSelection?
    /// The agent it was saved with, until another is picked: it stays although the device no longer has it.
    private var savedAgent: String?
    public var draftText = ""
    public var attachments: [DraftAttachmentItem] = []
    public private(set) var creatingSince: Date?
    public var isCreating: Bool { creatingSince != nil }
    /// What the last create or upload failed at, said once under the box.
    public var failure: SessionFailure?
    let noticeGate = ComposerNoticeGate()
    @ObservationIgnored private var draftRestored = false
    let pickNameIndex: (Range<Int>) -> Int

    init(store: AppStore, coordinator: AppCoordinator?, pickNameIndex: @escaping (Range<Int>) -> Int) {
        self.store = store
        self.coordinator = coordinator
        self.pickNameIndex = pickNameIndex
        modelMenu.coordinator = coordinator
    }

    // MARK: Opening

    /// Reopening a draft on the same hub keeps its attachments. Only the text can travel to another hub.
    public func open(from entry: NewSessionEntry) {
        restoreDraft()
        let written = hasDraft
        let previousDomainID = domainID
        switch entry {
        case .home:
            guard !written || domain == nil || domainID != store.newSessionDomainID else { return }
            if written { resetTarget() } else { reset() }
            let start = homeStart()
            domainID = start.domainID
            sourceSessionID = start.session
        case .branch(let domainID, _, _, _):
            if written { clearTarget() } else { reset() }
            self.domainID = domainID
            sourceSessionID = nil
        case .session(let id):
            if written { resetTarget() } else { reset() }
            domainID = id.domainID
            sourceSessionID = id
        }
        if domainID != previousDomainID { attachments.removeAll() }
        self.entry = entry
        failure = nil
    }

    /// The session last looked at in the filtered domain, or without a filter in the one the app works in, else that
    /// domain's first session, else just the domain.
    private func homeStart() -> (domainID: String?, session: ScopedSessionID?) {
        if let last = store.lastViewedSessionID, store.domain(id: last.domainID)?.sessions[last.sessionID] != nil {
            return (last.domainID, last)
        }
        let repositories = store.mergedSessionTree().repositories.filter { $0.domainID == store.newSessionDomainID }
        if let top = repositories.lazy.flatMap(\.branches).first(where: { !$0.sessions.isEmpty })?.sessions.first {
            return (top.scopedID.domainID, top.scopedID)
        }
        return (store.newSessionDomainID, nil)
    }

    private func restoreDraft() {
        guard !draftRestored else { return }
        draftRestored = true
        if draftText.isEmpty, let saved = coordinator?.preferences.drafts[LocalPreferences.newSessionDraftKey] {
            draftText = saved
        }
    }

    private func clearTarget() {
        pickedDeviceID = nil
        pickedPlace = nil
    }

    private func resetSettings() {
        modelMenu.clearSelection()
        savedModel = nil
        savedAgent = nil
        picks = [:]
    }

    private func resetTarget() {
        clearTarget()
        agentPick = .start
        resetSettings()
    }

    private func reset() {
        resetTarget()
        draftText = ""
        attachments = []
        failure = nil
    }

    // MARK: What the Page Shows

    var domain: DomainModel? {
        domainID.flatMap(store.domain(id:))
    }

    // Typing re-evaluates the composer and its menus many times. Track the source
    // collections on every read, but decode capabilities and sort projects only on change.
    private struct Inputs: Equatable {
        let id: String
        let reachable: Bool
        let devices: [String: Device]
        let hosts: [String: HostInfo]
        let workspaces: [String: CoveWorkspace]
        let hasCursor: Bool
    }
    @ObservationIgnored private var cachedWorld: (inputs: Inputs, world: NewSessionWorld)?

    public var world: NewSessionWorld? {
        guard let domain else { return nil }
        let inputs = Inputs(
            id: domain.id, reachable: domain.isReachable,
            devices: domain.devices, hosts: domain.hosts, workspaces: domain.workspaces,
            hasCursor: domain.hasWorktreeCursor)
        if let cachedWorld, cachedWorld.inputs == inputs { return cachedWorld.world }
        let world = NewSessionWorld(domain: domain)
        cachedWorld = (inputs, world)
        return world
    }

    /// The one target: what the bar shows is what `session/create` gets. Until something is picked it follows the
    /// entry as the hub's lists arrive.
    public var target: NewSessionTarget? {
        guard let world else { return nil }
        if let pickedDeviceID {
            guard let pickedPlace else { return NewSessionRules.deviceTarget(world, deviceID: pickedDeviceID) }
            return NewSessionTarget(domainID: world.domainID, deviceID: pickedDeviceID, place: pickedPlace)
        }
        return NewSessionRules.startTarget(world, entry: entry, source: source)
    }

    public var device: NewSessionDeviceOption? {
        guard let target else { return nil }
        return world?.device(target.deviceID)
    }

    public func machineName(for deviceID: String) -> String {
        world?.machineName(for: deviceID) ?? deviceID
    }

    public var agents: [NewSessionAgentOption] {
        NewSessionRules.pickerAgents(on: device)
    }

    public var agent: NewSessionAgentOption? {
        let device = self.device
        switch agentPick {
        case .start:
            return NewSessionRules.startAgent(
                on: device, sessionAgent: sessionAgent, lastAgent: coordinator?.preferences.lastAgent)
        case .device:
            return NewSessionRules.deviceAgent(on: device)
        case .chosen(let id):
            return agents.first { $0.id == id } ?? saved(id, on: device) ?? NewSessionRules.deviceAgent(on: device)
        }
    }

    private func saved(_ id: String, on device: NewSessionDeviceOption?) -> NewSessionAgentOption? {
        guard let device, id == savedAgent else { return nil }
        // Every device has a terminal; it is just not an agent to pick.
        if id == AutomationText.terminalAgent { return NewSessionAgentOption(id: id, name: id, isTerminalOnly: true) }
        return NewSessionRules.chatAgents(on: device).first { $0.id == id }
            ?? NewSessionAgentOption(id: id, name: id, installed: false)
    }

    public var config: ComposerConfig {
        ComposerConfig(launch: agent?.launchConfig ?? [], selections: picks)
    }

    public var modelTarget: ModelMenuTarget? {
        coordinator?.modelMenuTarget(device: device, agent: agent)
    }

    public func loadModelMenu() async {
        await coordinator?.loadModelMenu(modelMenu, target: modelTarget)
    }

    public var selectedModel: ModelSelection? {
        modelMenu.launchSelection(for: modelTarget, fallback: config, saved: savedModel)
    }

    public var modelAttachments: [DraftAttachmentItem] {
        guard !attachments.isEmpty else { return [] }
        let images = modelMenu.supportsImages(selectedModel)
        return attachments.map { $0.forModel(imageInput: images) }
    }

    public var label: NewSessionTargetLabel? {
        guard let world, let target else { return nil }
        return NewSessionRules.label(world, target: target)
    }

    public var placeName: NewSessionPlaceName? {
        guard let world, let target else { return nil }
        return NewSessionRules.placeName(world, target: target)
    }

    /// The reason line under the box.
    public var unavailableReason: NewSessionUnavailableReason? {
        guard let world, let target else { return nil }
        return NewSessionRules.unavailableReason(world, target: target, agent: agent)
    }

    public var hasDraft: Bool {
        !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
    }

    public var canSend: Bool {
        guard !isCreating, !modelMenu.loading, composerNotice == nil, let target, target.place != .nowhere,
            agent?.installed == true
        else { return false }
        if let notice = unknownRequest {
            switch notice.state {
            case .unknown, .pending: return false
            case .failed, .done: break
            }
        }
        if attachments.contains(where: \.isUploading) { return false }
        return !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || attachments.contains(where: \.isReadyToSend)
    }

    /// The session the page takes its defaults from, as the list has it now.
    private var source: NewSessionSource? {
        guard let id = sourceSessionID,
            let session = store.domain(id: id.domainID)?.sessions[id.sessionID]
        else { return nil }
        let match = session.checkoutID.flatMap { checkoutID in
            world?.projects.first { $0.deviceID == session.device && $0.checkout(id: checkoutID) != nil }
        }
        let location = session.location(matchedProjectID: match?.id)
        return NewSessionSource(
            domainID: id.domainID, deviceID: session.device,
            workspaceID: location.workspaceID, worktreeID: location.worktreeID,
            agent: session.summary.agent.id)
    }

    private var sessionAgent: String? {
        guard case .session = entry else { return nil }
        return source?.agent
    }

    // MARK: Choosing

    /// Another device: its defaults (first project, first installed agent and its settings); the draft stays.
    public func chooseDevice(_ deviceID: String) {
        guard deviceID != target?.deviceID else { return }
        pickedDeviceID = deviceID
        pickedPlace = nil
        agentPick = .device
        resetSettings()
        failure = nil
    }

    public func choose(_ place: NewSessionPlace) {
        guard let target else { return }
        pickedDeviceID = target.deviceID
        pickedPlace = place
        failure = nil
    }

    /// Resolve the new agent’s preference against this device’s menu.
    public func chooseAgent(_ id: String) {
        guard id != agent?.id else { return }
        agentPick = .chosen(id)
        resetSettings()
        failure = nil
    }

    public func pick(option id: String, value: String) {
        picks[id] = value
        failure = nil
    }

    // MARK: Connection

    public var composerNotice: ComposerNotice? {
        guard let domain, let target else { return nil }
        return ComposerNotice.make(
            domain: domain, deviceID: target.deviceID, deviceOnline: device?.online ?? false,
            machine: machineName(for: target.deviceID))
    }

    public var visibleComposerBlock: ComposerBlock? { noticeGate.visible(composerNotice) }

    public func waitOutComposerNotice() async {
        guard let domain else { return }
        await noticeGate.wait(for: composerNotice, now: domain.now) { composerNotice }
    }

    public func retryConnection() async {
        guard let domainID else { return }
        await coordinator?.retryDomain(id: domainID)
    }

    // MARK: An Automation's Box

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

    // MARK: Creating

    public var unknownRequest: UnknownRequestNotice? {
        guard let notice = coordinator?.unknownRequest, notice.domainID == domainID, notice.operation == .createSession
        else { return nil }
        return notice
    }

    public func checkUnknownRequest() async -> ScopedSessionID? {
        await coordinator?.checkUnknownRequest()
    }

    public func dismissUnknownRequest() {
        coordinator?.dismissUnknownRequest()
    }

    /// One `session/create` (a new worktree made in the same call). Returns the new session, or nil when it did
    /// not start: the failure is said under the box, or an unknown result waits in the coordinator's banner.
    public func create() async -> ScopedSessionID? {
        guard canSend, let coordinator, let target, let agent,
            let place = NewSessionRules.createPlace(target.place)
        else { return nil }
        var expected = modelTarget
        if !modelMenu.isCurrent(expected) {
            await loadModelMenu()
            // A probe can change the catalogue mid-page. Use the view's refresh or read the new revision once.
            if let latest = modelTarget, latest != expected, self.target == target,
                latest.sameScope(as: expected), latest.signedOut == expected?.signedOut
            {
                expected = latest
                if !modelMenu.isCurrent(latest) { await loadModelMenu() }
            }
            guard canSend, self.target == target, expected == modelTarget, modelMenu.isCurrent(expected) else {
                return nil
            }
        }
        let machine = machineName(for: target.deviceID)
        let settings = NewSessionRules.launchSettings(agent.launchConfig, picks: picks)
        creatingSince = domain?.now()
        failure = nil
        defer { creatingSince = nil }
        do {
            guard
                let created = try await coordinator.createSession(
                    domainID: target.domainID,
                    deviceID: target.deviceID,
                    agentID: agent.id,
                    place: place,
                    promptText: draftText,
                    attachments: modelAttachments,
                    modelSelection: selectedModel,
                    config: settings.isEmpty ? nil : settings
                )
            else { return nil }
            await coordinator.rememberLastAgent(agent.id)
            reset()
            return created
        } catch {
            let result = SessionFailure.creating(error: error, machine: machine)
            failure = result.failure
            if case .fresh(let projectID, _) = target.place, let kept = result.kept {
                coordinator.retain(keptWorktree: kept, in: projectID, domainID: target.domainID)
                pickedDeviceID = target.deviceID
                pickedPlace = .checkout(projectID: projectID, worktreeID: kept.id)
            }
            return nil
        }
    }

    /// A late confirmation must not discard edits made since the request was sent.
    func confirm(_ submitted: UnknownRequestNotice.SubmittedDraft) {
        if draftText == submitted.text && attachments.map(\.id) == submitted.attachmentIDs {
            reset()
        }
    }

    /// Keeps the draft across launches.
    public func persistDraft() async {
        await coordinator?.persistDraft(draftText, key: LocalPreferences.newSessionDraftKey)
    }
}

import AgentBridgeKit
import Foundation

extension SessionDetailModel {
    public var modelMenuTarget: ModelMenuTarget? {
        guard !header.deviceID.isEmpty, !header.agentID.isEmpty,
            !header.isArchived || resumePreview?.serviceRemoved == true
        else {
            return nil
        }
        return ModelMenuTarget(domain: domainModel, device: header.deviceID, agent: header.agentID)
    }

    public func loadModelMenu() async {
        await modelMenu.load(modelMenuTarget, client: client)
    }

    var activeModel: ModelSelection? {
        if let awaitingModelUpdate { return awaitingModelUpdate }
        let row = domainModel.sessions[sessionID]
        let stamp = row?.summary.ext?["_cove"]
        guard let provider = row?.service ?? stamp?["service"]?.stringValue else {
            return composerConfig.reportedModel
        }
        guard let model = stamp?["model"]?.stringValue else { return nil }
        return ModelSelection(service: provider, model: model, effort: stamp?["effort"]?.stringValue)
    }

    var pendingModel: PendingSwitch? { domainModel.sessions[sessionID]?.pendingSwitch }

    public var selectedModel: ModelSelection? {
        if let switchingTo { return switchingTo }
        if let writingModel { return writingModel }
        if let pending = pendingModel, let name = pending.model {
            return ModelSelection(service: pending.service, model: name, effort: pending.effort)
        }
        return activeModel
    }

    public var canSubmitModel: Bool {
        guard !header.isCached, writingModel == nil, switchingTo == nil else { return false }
        guard pendingModel != nil else { return true }
        return header.canSendPrompt && !isSending && !awaitingResend && heldMessages.isEmpty
            && !localQueue.contains(where: \.deferred)
    }

    public var modelAttachments: [DraftAttachmentItem] {
        guard !attachments.isEmpty else { return [] }
        let images = modelMenu.supportsImages(selectedModel, registrations: domainModel.modelsByProvider)
        return attachments.map { $0.forModel(imageInput: images) }
    }

    /// A subscription-only change is native ABP. Once a service is involved, one hub operation
    /// selects the entire tuple, including a literal null service when returning to subscription.
    public func setModel(_ choice: ModelSelection) async {
        guard writingModel == nil, !isSending, header.isInteractive,
            choice.service != nil || modelMenu.subscriptionEnabled
        else { return }
        modelMenu.remember(choice, for: header.agentID)
        guard choice != selectedModel else { return }
        guard !header.isWorking, pendingCard == nil else {
            failure = SessionFailure(action: .changeSetting, reason: .agentBusy)
            return
        }
        let previous = pendingModel
        writingModel = choice
        defer { writingModel = nil }
        failure = nil
        if choice.service == nil, previous == nil, activeModel?.service == nil {
            let changes = composerConfig.changes(
                model: choice.model, effort: choice.effort, menuEfforts: modelMenu.item(for: choice)?.efforts)
            for change in changes {
                await setConfigOption(id: change.id, value: change.value)
                guard failure == nil else { return }
            }
            return
        }
        do {
            let result = try await client.call(
                CoveOps.sessionSwitchService,
                SessionSwitchServiceParams(
                    session: sessionID, service: choice.service, model: choice.model, effort: choice.effort))
            let pending = result.pending
            domainModel.updatePendingSwitch(
                PendingSwitch(service: pending.service, model: pending.model, effort: pending.effort),
                replacing: previous, session: sessionID)
            switches.hadPending = pendingModel != nil
        } catch {
            failure = SessionFailure(action: .changeSetting, error: error, machine: header.deviceName)
        }
    }
}

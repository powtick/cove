import Foundation

extension NewSessionModel {
    public var attachmentContext: ComposerAttachmentContext? {
        guard let domain, let target, let coordinator, let client = coordinator.client(for: domain.id) else {
            return nil
        }
        let limits = domain.constants
        return ComposerAttachmentContext(
            domainID: domain.id, machine: machineName(for: target.deviceID), limits: limits,
            client: client, transfer: coordinator.fileTransferClient
        ) { mime, size, asFile, count in
            AttachmentRules.decide(
                mime: mime, sizeBytes: size, sendAsFile: asFile, productLimits: limits, existingCount: count)
        }
    }
}

extension AppCoordinator {
    /// The new-session page's model; made once and kept, so the page finds what was written when it comes back.
    public var newSession: NewSessionModel {
        if let newSessionModel { return newSessionModel }
        let model = NewSessionModel(store: appStore, coordinator: self, pickNameIndex: { Int.random(in: $0) })
        newSessionModel = model
        return model
    }
}

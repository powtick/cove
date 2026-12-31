import Foundation

extension SessionDetailModel {
    public var attachmentContext: ComposerAttachmentContext? {
        let limits = domainModel.constants
        let capability = header.capabilities.attachmentCapability
        return ComposerAttachmentContext(
            domainID: domainModel.id, machine: header.deviceName, limits: limits,
            client: client, transfer: fileTransfer
        ) { mime, size, asFile, count in
            AttachmentRules.decide(
                mime: mime, sizeBytes: size, sendAsFile: asFile, capability: capability,
                domainMaxBytes: Int64(limits.attachmentMaxBytes), existingCount: count,
                productMaxCount: limits.maxAttachmentsPerMessage)
        }
    }

    /// Downloads an attachment by `ref` for full-screen preview or Quick Look.
    public func downloadAttachment(ref: String) async throws -> DownloadedFile {
        await client.beginTransfer()
        defer { Task { await client.endTransfer() } }
        guard let fileTransfer, let ctx = try await client.fileTransferContext() else {
            throw FileTransferError.noAddresses
        }
        return try await fileTransfer.download(
            ref: ref,
            address: ctx.address,
            bearerToken: ctx.bearerToken,
            pinnedFingerprint: ctx.fingerprint
        )
    }
}

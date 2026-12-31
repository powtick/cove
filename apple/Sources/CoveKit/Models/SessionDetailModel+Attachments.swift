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
        try await client.downloadAttachment(ref: ref, fileTransfer: fileTransfer)
    }
}

extension AppCoordinator {
    public func approvalAttachment(domain: String, ref: String) async throws -> DownloadedFile {
        #if DEBUG
            if ref == "tool-demo", !inbox.sampleCards.isEmpty {
                return DownloadedFile(
                    data: Data("Review the billing export on Friday.".utf8), contentType: "text/plain")
            }
        #endif
        guard let client = client(for: domain) else { throw FileTransferError.noAddresses }
        return try await client.downloadAttachment(ref: ref, fileTransfer: fileTransferClient)
    }
}

extension DomainClient {
    nonisolated fileprivate func downloadAttachment(ref: String, fileTransfer: FileTransferClient?) async throws
        -> DownloadedFile
    {
        let client = self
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

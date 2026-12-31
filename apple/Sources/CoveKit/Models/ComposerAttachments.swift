import Foundation

#if canImport(UniformTypeIdentifiers)
    import UniformTypeIdentifiers
#endif

/// The target supplies the hub and the rules for this message. The composer owns the draft.
@MainActor
public struct ComposerAttachmentContext {
    let domainID: String
    let machine: String
    let limits: SharedConstants
    let client: DomainClient
    let transfer: FileTransferClient?
    let decide: (_ mime: String, _ sizeBytes: Int64, _ sendAsFile: Bool, _ existingCount: Int) -> AttachmentDecision
}

@MainActor
public protocol AttachmentComposer: AnyObject, Sendable {
    var attachmentContext: ComposerAttachmentContext? { get }
    var attachments: [DraftAttachmentItem] { get set }
    var failure: SessionFailure? { get set }
}

extension AttachmentComposer {
    public func addPhoto(data: Data) async {
        guard let context = attachmentContext else { return }
        do {
            let photo = try PhotoProcessor.processPhoto(
                data: data, originalName: "photo.jpg", maxLongEdge: context.limits.photoMaxLongEdgePx)
            await addFile(data: photo.data, fileName: photo.fileName, mime: photo.mime)
        } catch {
            failure = SessionFailure(action: .attach, error: error, machine: context.machine)
        }
    }

    public func addFile(at url: URL) async {
        guard let context = attachmentContext else { return }
        do {
            let file = try await readAttachment(at: url)
            guard context.domainID == attachmentContext?.domainID else { return }
            await addFile(data: file.data, fileName: url.lastPathComponent, mime: file.mime)
        } catch {
            guard context.domainID == attachmentContext?.domainID else { return }
            failure = SessionFailure(action: .attach, error: error, machine: context.machine)
        }
    }

    public func addFile(data: Data, fileName: String, mime: String) async {
        guard let context = attachmentContext else { return }
        let size = Int64(data.count)
        let state: DraftAttachmentItem.UploadState
        var asFile = false
        switch context.decide(mime, size, false, attachments.count) {
        case .accepted(let kind):
            state = .uploading(progress: 0)
            asFile = kind == .attachment
        case .tooLarge(let maxBytes):
            state = .tooLarge(maxBytes: maxBytes)
        case .tooMany:
            failure = SessionFailure(
                action: .attach, reason: .tooManyAttachments(max: context.limits.maxAttachmentsPerMessage))
            return
        case .unsupported:
            failure = SessionFailure(action: .attach, reason: .attachmentsUnsupported)
            return
        }
        let item = DraftAttachmentItem(
            id: UUIDv7.generate(), name: fileName, mime: mime, sizeBytes: size,
            isImage: mime.lowercased().hasPrefix("image/"), sendAsFile: asFile, data: data, state: state)
        attachments.append(item)
        if item.isUploading { await upload(item, using: context) }
    }

    public func removeAttachment(id: String) {
        attachments.removeAll { $0.id == id }
    }

    public func toggleSendAsFile(id: String) {
        guard let index = attachments.firstIndex(where: { $0.id == id }), attachments[index].isImage,
            let context = attachmentContext
        else { return }
        let item = attachments[index]
        let kind: AttachmentPartKind
        if case .uploaded = item.state, item.mime.isEmpty {
            // One of an automation's, which was saved as an image: it can always go as one again.
            kind = item.sendAsFile ? .image : .attachment
        } else {
            guard case .accepted(let decided) = context.decide(item.mime, item.sizeBytes, !item.sendAsFile, 0),
                (decided == .image) == item.sendAsFile
            else {
                failure = SessionFailure(action: .attach, reason: .attachmentsUnsupported)
                return
            }
            kind = decided
        }
        attachments[index].sendAsFile.toggle()
        if case .uploaded(let ref, _) = item.state {
            attachments[index].state = .uploaded(ref: ref, partKind: kind)
        }
    }

    public func retryAttachment(id: String) async {
        guard let index = attachments.firstIndex(where: { $0.id == id }), case .failed = attachments[index].state,
            let context = attachmentContext
        else { return }
        attachments[index].state = .uploading(progress: 0)
        await upload(attachments[index], using: context)
    }

    func updateProgress(_ progress: Double, for id: String) {
        guard let index = attachments.firstIndex(where: { $0.id == id }), attachments[index].isUploading else { return }
        attachments[index].state = .uploading(progress: progress)
    }

    private func remember(_ session: UploadSession, for id: String, domainID: String) {
        guard let index = attachments.firstIndex(where: { $0.id == id }) else { return }
        attachments[index].uploadSession = session
        attachments[index].uploadDomainID = domainID
    }

    private func upload(_ item: DraftAttachmentItem, using context: ComposerAttachmentContext) async {
        do {
            await context.client.beginTransfer()
            defer { Task { await context.client.endTransfer() } }
            guard let transfer = context.transfer, let hub = try await context.client.fileTransferContext() else {
                throw FileTransferError.noAddresses
            }
            guard attachments.contains(where: { $0.id == item.id }) else { return }
            let done = try await transfer.upload(
                data: item.data, name: item.name, mime: item.mime,
                address: hub.address, bearerToken: hub.bearerToken, pinnedFingerprint: hub.fingerprint,
                existingSession: item.uploadDomainID == context.domainID ? item.uploadSession : nil,
                onSessionCreated: { session in
                    await self.remember(session, for: item.id, domainID: context.domainID)
                },
                onProgress: { progress in await self.updateProgress(progress, for: item.id) })
            guard let index = attachments.firstIndex(where: { $0.id == item.id }) else { return }
            let choice = context.decide(done.mime, Int64(done.size), attachments[index].sendAsFile, 0)
            let kind: AttachmentPartKind = choice == .accepted(.image) && done.kind == .image ? .image : .attachment
            attachments[index].sendAsFile = kind == .attachment
            attachments[index].state = .uploaded(ref: done.ref, partKind: kind)
        } catch {
            guard let index = attachments.firstIndex(where: { $0.id == item.id }) else { return }
            if case FileTransferError.attachmentTooLarge(let max) = error {
                attachments[index].state = .tooLarge(maxBytes: max)
            } else {
                let problem = SessionFailure(action: .attach, error: error, machine: context.machine)
                attachments[index].state = .failed(message: problem.sentence)
            }
        }
    }
}

@concurrent private func readAttachment(at url: URL) async throws -> (data: Data, mime: String) {
    #if canImport(UniformTypeIdentifiers)
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
    #else
        let mime: String? =
            switch url.pathExtension.lowercased() {
            case "jpg", "jpeg": "image/jpeg"
            case "png": "image/png"
            case "gif": "image/gif"
            case "webp": "image/webp"
            case "pdf": "application/pdf"
            case "txt": "text/plain"
            default: nil
            }
    #endif
    return (try Data(contentsOf: url), mime ?? "application/octet-stream")
}

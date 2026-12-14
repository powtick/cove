import Foundation
import Testing

@testable import CoveKit

@Suite("Composer attachments", .timeLimit(.minutes(1)))
@MainActor
struct ComposerAttachmentTests {
    @Test func beforeSessionCreationOnlyTheHubLimitsApply() {
        let limits = SharedConstants.defaults
        let max = Int64(limits.attachmentMaxBytes)
        func decide(_ size: Int64, count: Int = 0) -> AttachmentDecision {
            AttachmentRules.decide(
                mime: "image/svg+xml", sizeBytes: size, sendAsFile: false,
                productLimits: limits, existingCount: count)
        }
        #expect(decide(max) == .accepted(.image))
        #expect(decide(max + 1) == .tooLarge(maxBytes: max))
        #expect(decide(1, count: limits.maxAttachmentsPerMessage) == .tooMany)
    }

    @Test(arguments: [
        ("photo.JpG", "image/jpeg"),
        ("photo.jpeg", "image/jpeg"),
        ("page.png", "image/png"),
        ("animation.gif", "image/gif"),
        ("preview.webp", "image/webp"),
        ("doc.pdf", "application/pdf"),
        ("note.txt", "text/plain"),
        ("README", "application/octet-stream"),
    ])
    func addingAFileByURLPreservesItsBytesAndInfersItsMIME(name: String, mime: String) async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString)-\(name)")
        let data = Data([1, 2, 3])
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }

        let transfer = FileTransferClient(transport: MockUploadHTTPTransport())
        let harness = await DetailHarness.connected(fileTransfer: transfer)
        await harness.detail.addFile(at: url)
        await harness.client.disconnect()

        let item = try #require(harness.detail.attachments.first)
        #expect(item.name == url.lastPathComponent)
        #expect(item.data == data)
        #expect(item.mime == mime)
        #expect(item.isReadyToSend)
    }

    @Test func interruptedAttachmentsResumeAndOnlyImagesCanSwitchKinds() async throws {
        let http = MockUploadHTTPTransport()
        let h = try await MenuHarness.connected(httpTransport: http)
        let model = h.coordinator.newSession
        model.open(from: .home)
        await http.interruptNextPatch()
        await model.addFile(data: Data([1, 2]), fileName: "a.txt", mime: "text/plain")
        let item = try #require(model.attachments.first)
        guard case .failed = item.state else {
            Issue.record("Expected an interrupted upload")
            return
        }
        #expect(item.uploadSession != nil)
        await model.retryAttachment(id: item.id)
        #expect(await http.recorded.map(\.method) == ["POST", "PATCH", "HEAD", "PATCH"])
        let uploaded = try #require(model.attachments.first)
        #expect(uploaded.isReadyToSend)
        model.toggleSendAsFile(id: item.id)
        #expect(model.attachments.first == uploaded)
        model.removeAttachment(id: item.id)
        await model.addFile(data: Data([1]), fileName: "plot.svg", mime: "image/svg+xml")
        let image = try #require(model.attachments.first)
        #expect(image.state == .uploaded(ref: "file-ref-001", partKind: .image))
        model.toggleSendAsFile(id: image.id)
        #expect(model.attachments.first?.state == .uploaded(ref: "file-ref-001", partKind: .attachment))
    }

    @Test func theHubCanReportASmallerLimitThanTheNewSessionComposer() async throws {
        let http = MockUploadHTTPTransport()
        await http.configure(maxBytes: 1)
        let h = try await MenuHarness.connected(httpTransport: http)
        let model = h.coordinator.newSession
        model.open(from: .home)
        await model.addFile(data: Data([1, 2]), fileName: "a.txt", mime: "text/plain")
        #expect(model.attachments.first?.state == .tooLarge(maxBytes: 1))
    }

    @Test func theOpenSessionAppliesItsImageFormatsToTheSharedUpload() async throws {
        let http = MockUploadHTTPTransport()
        let harness = await DetailHarness.connected(fileTransfer: FileTransferClient(transport: http))
        let detail = harness.detail
        await detail.addFile(data: Data([1]), fileName: "plot.svg", mime: "image/svg+xml")
        let item = try #require(detail.attachments.first)
        #expect(item.isImage && item.sendAsFile)
        #expect(item.state == .uploaded(ref: "file-ref-001", partKind: .attachment))
        detail.toggleSendAsFile(id: item.id)
        #expect(detail.failure?.reason == .attachmentsUnsupported)
        #expect(detail.attachments.first == item)
        await harness.client.disconnect()
    }

    @Test func imageAndFileUseTheSameUploadedReference() async {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        detail.attachments = [
            DraftAttachmentItem(
                id: "image", name: "a.jpg", mime: "image/jpeg", sizeBytes: 1,
                isImage: true, data: Data([1]), state: .uploaded(ref: "r", partKind: .image))
        ]
        detail.toggleSendAsFile(id: "image")
        #expect(detail.attachments.first?.state == .uploaded(ref: "r", partKind: .attachment))
        #expect(detail.attachments.first?.sendAsFile == true)
        detail.toggleSendAsFile(id: "image")
        #expect(detail.attachments.first?.state == .uploaded(ref: "r", partKind: .image))
        await harness.client.disconnect()
    }

    @Test func lateProgressCannotOverwriteAnotherOrFinishedUpload() async {
        let harness = await DetailHarness.connected()
        let detail = harness.detail
        detail.attachments = [
            DraftAttachmentItem(
                id: "live", name: "a.jpg", mime: "image/jpeg", sizeBytes: 1, isImage: true,
                data: Data([1]), state: .uploading(progress: 0))
        ]
        detail.updateProgress(0.5, for: "removed")
        #expect(detail.attachments.first?.state == .uploading(progress: 0))
        detail.updateProgress(0.5, for: "live")
        #expect(detail.attachments.first?.state == .uploading(progress: 0.5))
        detail.attachments[0].state = .uploaded(ref: "r", partKind: .image)
        detail.updateProgress(1, for: "live")
        #expect(detail.attachments.first?.isReadyToSend == true)
        await harness.client.disconnect()
    }
}

import CoveKit
import QuickLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Shareable in-memory payload bridged to `ShareLink` without touching `FileManager` (code rule C11).
private struct DownloadedAttachmentTransferable: Transferable {
    let data: Data
    let fileName: String
    let contentType: UTType

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .data) { item in
            item.data
        }
        .suggestedFileName { item in
            item.fileName
        }
    }
}

/// Full-screen modal sheet downloading and previewing a delivered message attachment (`wave1` §2).
struct AttachmentPreviewSheet: View {
    @Bindable var model: SessionDetailModel
    let attachment: TimelineAttachment
    @Environment(\.dismiss) private var dismiss

    private struct Payload {
        let file: DownloadedFile
        let preview: AttachmentPreviewFile?
    }

    @State private var state: FileLoadState<Payload> = .idle

    private var reference: String? {
        guard let ref = attachment.ref, !ref.isEmpty else { return nil }
        return ref
    }

    var body: some View {
        NavigationStack {
            Group {
                switch state {
                case .idle, .loading:
                    LoadingBarsView()
                case .failed:
                    VStack(spacing: CoveTheme.Space.s2) {
                        StatusDotView(state: .error, size: CoveTheme.Size.dot)
                        Text(
                            reference == nil
                                ? String(localized: "Attachment unavailable") : String(localized: "Download failed")
                        )
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .multilineTextAlignment(.center)
                        if reference != nil {
                            Button {
                                Task { await loadAttachment() }
                            } label: {
                                Text("Retry")
                                    .font(CoveTheme.Typography.subheadlineMedium)
                                    .foregroundStyle(CoveTheme.Colors.onAccent)
                                    .padding(.horizontal, CoveTheme.Space.s2)
                                    .frame(minHeight: CoveTheme.Size.button)
                                    .background(CoveTheme.Colors.accent, in: Capsule())
                            }
                            .buttonStyle(.covePill)
                        }
                    }
                    .padding(CoveTheme.Space.s3)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                case .loaded(let payload):
                    loadedContent(payload.file, preview: payload.preview)
                }
            }
            .background(CoveTheme.Colors.win.ignoresSafeArea())
            .navigationTitle(attachment.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }
                }
                if case .loaded(let payload) = state {
                    let downloaded = payload.file
                    ToolbarItem(placement: .topBarTrailing) {
                        ShareLink(
                            item: DownloadedAttachmentTransferable(
                                data: downloaded.data,
                                fileName: attachment.name,
                                contentType: resolvedContentType(for: downloaded)
                            ),
                            preview: SharePreview(attachment.name)
                        ) {
                            Label("Share", systemImage: "square.and.arrow.up")
                        }
                    }
                }
            }
            .task(id: attachment.id) {
                await loadAttachment()
            }
        }
    }

    @ViewBuilder
    private func loadedContent(_ file: DownloadedFile, preview: AttachmentPreviewFile?) -> some View {
        if let preview, QLPreviewController.canPreview(preview.url as NSURL) {
            SystemFilePreview(file: preview)
        } else if let uiImage = UIImage(data: file.data) {
            AttachmentImage(image: uiImage, name: attachment.name)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                    HStack(spacing: CoveTheme.Space.s1Half) {
                        Image(systemName: "doc")
                            .font(CoveTheme.Typography.title2)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                            Text(attachment.name)
                                .font(CoveTheme.Typography.headline)
                                .foregroundStyle(CoveTheme.Colors.text)
                            let meta = [
                                file.contentType,
                                TimeFormatter.fileSize(bytes: Int64(file.data.count)),
                            ]
                            .filter { !$0.isEmpty }
                            .joined(separator: " · ")
                            Text(meta)
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        Spacer()
                    }
                    .padding(CoveTheme.Space.s2)
                    .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))

                    if let textPreview = utf8TextPreview(from: file) {
                        Text(textPreview)
                            .font(CoveTheme.Typography.code)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(CoveTheme.Space.s1Half)
                            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
                            .overlay {
                                RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                                    .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
                            }
                    } else {
                        Text("Use Share to open or save this file.")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
                .padding(CoveTheme.Space.s2)
            }
        }
    }

    private func loadAttachment() async {
        guard let ref = reference else {
            state = .failed
            return
        }
        state = .loading
        do {
            let file = try await model.downloadAttachment(ref: ref)
            let preview =
                attachment.isImage ? nil : try? await AttachmentPreviewFile.make(file.data, name: attachment.name)
            try Task.checkCancellation()
            state = .loaded(Payload(file: file, preview: preview))
        } catch {
            if !Task.isCancelled { state = .failed }
        }
    }

    private func resolvedContentType(for file: DownloadedFile) -> UTType {
        let mime = file.contentType.isEmpty ? attachment.mime : file.contentType
        if let mime, let type = UTType(mimeType: mime) {
            return type
        }
        return .data
    }

    private func utf8TextPreview(from file: DownloadedFile) -> String? {
        let maxBytes = 64 * 1024
        guard !file.data.isEmpty, file.data.count <= maxBytes, !file.data.contains(0) else {
            return nil
        }
        return String(data: file.data, encoding: .utf8)
    }
}

struct AttachmentImage: View {
    let image: UIImage
    let name: String

    var body: some View {
        Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .accessibilityLabel(name)
            .presentationDragIndicator(.visible)
    }
}

struct SystemFilePreview: UIViewControllerRepresentable {
    let file: AttachmentPreviewFile
    func makeCoordinator() -> Coordinator { Coordinator(file) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let file: AttachmentPreviewFile
        init(_ file: AttachmentPreviewFile) { self.file = file }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
            file.url as NSURL
        }
    }
}

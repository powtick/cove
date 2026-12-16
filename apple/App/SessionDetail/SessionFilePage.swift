import CoveKit
import QuickLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Pushed directly from a reply or from a directory. The editor never writes on navigation.
struct SessionFilePage: View {
    @State private var file: SessionFileDocument
    @State private var confirmDiscard = false
    @State private var share: SharedFile?
    @State private var pageWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var textButtonWidth = NavigationTitleWidth.textButtonBase

    init(model: SessionDetailModel, link: SessionFileLink) {
        _file = State(initialValue: SessionFileDocument(session: model, link: link))
    }

    private var online: Bool { file.session.filesOnline }
    private var busy: Bool { file.saving || file.loading }
    private var titleWidthCap: CGFloat {
        NavigationTitleWidth.cap(
            pageWidth: pageWidth,
            leading: file.editing ? textButtonWidth : CoveTheme.Size.hit,
            trailing: (file.editing || file.editable) ? textButtonWidth : 0
        )
    }
    private var quickLook: Bool {
        guard let type = UTType(filenameExtension: (file.link.name as NSString).pathExtension) else { return false }
        return type.conforms(to: .image) || type.conforms(to: .pdf)
    }

    var body: some View {
        VStack(spacing: 0) {
            if file.tooLarge {
                failureLine(.tooLarge)
            } else if let failure = file.failure {
                failureLine(failure)
            }
            if file.editing {
                editor
            } else if let content = file.text {
                SessionFilePreview(file: file, text: content)
            } else if let size = file.binarySize {
                binary(size: size)
            } else if file.loading {
                LoadingBarsView().padding(CoveTheme.Space.s2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(CoveTheme.Colors.win)
        .measurePageWidth($pageWidth)
        .navigationTitle(file.link.name)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(file.editing)
        .toolbar {
            ToolbarItem(placement: .title) {
                Text(verbatim: file.link.name)
                    .font(CoveTheme.Typography.headline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .capped(.horizontal, at: titleWidthCap)
            }
            if file.editing {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        if file.dirty { confirmDiscard = true } else { Task { await file.discard() } }
                    }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { Task { await file.save() } }
                        .disabled(!file.canSave)
                }
            } else if file.editable {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Edit") { file.edit() }.disabled(!online || busy)
                }
            }
        }
        .alert("Discard changes?", isPresented: $confirmDiscard) {
            Button("Discard", role: .destructive) { Task { await file.discard() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Unsaved changes will be lost")
        }
        .sheet(item: $share) { SharedFileSheet(file: $0.file) }
        .task(id: online) {
            guard online else { return }
            await file.reload()
        }
        .task(id: online ? file.link.path : nil) {
            await file.session.watchFile(file.link.path) { await file.reload() }
        }
        .onChange(of: file.session.fileSessionWorking) { _, running in
            if !running { Task { await file.refreshDiff() } }
        }
    }

    private var editor: some View {
        @Bindable var file = file
        return VStack(spacing: 0) {
            if file.conflictVersion != nil {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("File changed elsewhere")
                            .font(CoveTheme.Typography.bodyMedium)
                            .padding(.vertical, CoveTheme.Space.s1)
                        conflictAction("Reload") { await file.reload(discardingConflict: true) }
                        conflictAction("Overwrite Anyway") { await file.overwrite() }.disabled(file.tooLarge)
                        conflictAction("Save a Copy") { await file.saveCopy(word: String(localized: "copy")) }
                            .disabled(file.tooLarge)
                    }
                    .padding(.horizontal, CoveTheme.Space.s2)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: CoveTheme.Size.hit * 4 + CoveTheme.Space.s2)
                .background(CoveTheme.Colors.fill)
                .disabled(!online || busy)
            }
            FileTextEditor(text: $file.draft, locked: busy, conflict: file.conflictVersion != nil)
        }
    }

    private func conflictAction(_ title: LocalizedStringKey, action: @escaping @MainActor () async -> Void) -> some View
    {
        Button {
            Task { await action() }
        } label: {
            Text(title)
                .font(CoveTheme.Typography.body)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
    }

    private func failureLine(_ failure: SessionFileDocument.Failure) -> some View {
        HStack {
            Text(failure.message)
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
            if !file.editing, online, !busy {
                Button("Retry") {
                    Task {
                        if failure == .download {
                            if quickLook { _ = await file.download() } else { await downloadAndShare() }
                        } else if file.hasMore {
                            await file.readMore()
                        } else {
                            await file.reload()
                        }
                    }
                }
                .frame(minHeight: CoveTheme.Size.hit)
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
    }

    @ViewBuilder
    private func binary(size: Int) -> some View {
        if quickLook, let preview = file.preview, QLPreviewController.canPreview(preview.url as NSURL) {
            SystemFilePreview(file: preview).id(preview.url)
        } else if quickLook && file.preview == nil {
            VStack {
                if file.downloading { LoadingBarsView() } else { Color.clear }
            }
            .task(id: online ? file.version : nil) {
                if online { _ = await file.download() }
            }
        } else {
            VStack(spacing: CoveTheme.Space.s2) {
                Spacer()
                Image(systemName: "doc").font(CoveTheme.Typography.largeTitle)
                    .foregroundStyle(CoveTheme.Colors.text3)
                Text(verbatim: file.link.name).font(CoveTheme.Typography.body)
                Text(Int64(size), format: .byteCount(style: .file))
                    .font(CoveTheme.Typography.code).foregroundStyle(CoveTheme.Colors.text2)
                Spacer()
                Button {
                    Task { await downloadAndShare() }
                } label: {
                    Label("Share", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit)
                        .background(CoveTheme.Colors.accent, in: Capsule())
                        .foregroundStyle(CoveTheme.Colors.win)
                }
                .buttonStyle(.covePill)
                .disabled(!online || file.downloading)
            }
            .padding(CoveTheme.Space.s2)
        }
    }

    private func downloadAndShare() async {
        if let preview = await file.download() { share = SharedFile(file: preview) }
    }
}

private struct SharedFile: Identifiable {
    let file: AttachmentPreviewFile
    var id: URL { file.url }
}

private struct SharedFileSheet: UIViewControllerRepresentable {
    let file: AttachmentPreviewFile
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

extension SessionFileDocument.Failure {
    fileprivate var message: LocalizedStringKey {
        switch self {
        case .open: "Couldn't open this file"
        case .download: "Couldn't download the file"
        case .denied: "Access denied"
        case .missing: "File not found"
        case .save: "Couldn't save the file"
        case .tooLarge: "Files over 1 MB can't be saved"
        case .writeDenied: "You don't have permission to save this file"
        case .readOnly: "This location is read-only. The file wasn't saved"
        case .offline: "The device is offline. The file wasn't saved"
        case .exists: "A file with that name already exists"
        }
    }
}

import CoveKit
import QuickLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Pushed directly from a reply or from a directory. The editor never writes on navigation.
struct SessionFilePage: View {
    @State private var file: SessionFileDocument
    @State private var confirmDiscard = false
    @State private var handOff: FileHandOff
    /// Preview or source, as switched in the menu; nil: the preview, or the source when opened at a line.
    @State private var showSource: Bool?
    /// The language picked in the menu (`.some(nil)`: plain text); nil: the one the file's name says.
    @State private var pickedLanguage: String??
    @State private var next: SessionLinkTarget?
    @State private var pageWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var textButtonWidth = NavigationTitleWidth.textButtonBase

    init(model: SessionDetailModel, link: SessionFileLink) {
        let file = SessionFileDocument(session: model, link: link)
        _file = State(initialValue: file)
        _handOff = State(initialValue: FileHandOff(name: link.name) { await file.download() })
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
        let ext = FileKind.extensionOf(file.link.name, platform: file.session.devicePlatform)
        guard !ext.isEmpty, let type = UTType(filenameExtension: ext) else { return false }
        return type.conforms(to: .image) || type.conforms(to: .pdf)
    }
    /// How the page shows this file (design/files.md §7), by the shared rules.
    private var kind: FileKind {
        FileKind.of(
            file.link.name, first: file.text?.lines.first, binary: file.binarySize != nil,
            platform: file.session.devicePlatform)
    }
    /// A rendered view needs the whole text: a file read in pages shows its source.
    private var rendered: Bool {
        file.previewSource != nil && [.markdown, .csv, .tsv, .json, .html, .mermaid, .svg].contains(kind.view)
    }
    private var sourceShown: Bool { !rendered || (showSource ?? (file.link.line != nil)) }
    private var language: String? { pickedLanguage ?? kind.language }
    /// The folder the file is in: where its document links and pictures start.
    private var folder: String { file.link.directory }

    var body: some View {
        if let folder = file.folder {
            DirectoryPage(folder: folder)
        } else {
            page
        }
    }

    private var page: some View {
        VStack(spacing: 0) {
            if let progress = file.readProgress {
                ProgressView(value: progress).progressViewStyle(.linear).accessibilityLabel(
                    Text(verbatim: file.link.name))
            }
            if file.tooLarge {
                failureLine(.tooLarge)
            } else if let failure = file.failure {
                failureLine(failure)
            }
            if file.editing {
                editor
            } else if let content = file.text {
                if sourceShown {
                    SessionFilePreview(file: file, text: content, language: language)
                } else if let source = file.previewSource {
                    FileRenderedContent(
                        text: source, kind: kind, anchor: file.link.anchor,
                        onLink: { link in
                            Task { if let target = await file.session.linkTarget(link, base: folder) { next = target } }
                        },
                        neighbor: { url, kind in await file.session.relatedFile(url, base: folder, as: kind) },
                        onShowSource: { showSource = true })
                }
            } else if let size = file.binarySize {
                binary(size: size)
            } else if file.loading {
                LoadingBarsView().padding(CoveTheme.Space.s2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(CoveTheme.Colors.win)
        .environment(\.sessionDevicePlatform, file.session.devicePlatform)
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
            } else {
                if file.editable {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Edit") { file.edit() }.disabled(!online || busy)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) { pageMenu }
            }
        }
        .navigationDestination(item: $next) { LinkedFilesPage(model: file.session, target: $0) }
        .fileHandOff(handOff)
        .alert("Discard changes?", isPresented: $confirmDiscard) {
            Button("Discard", role: .destructive) { Task { await file.discard() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Unsaved changes will be lost")
        }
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

    /// The page's menu (design/files.md §7, §8): Source and the language, then Quick Look, Open and Share.
    private var pageMenu: some View {
        Menu {
            if rendered {
                Toggle(isOn: Binding(get: { sourceShown }, set: { showSource = $0 })) {
                    Label("Source", systemImage: "chevron.left.forwardslash.chevron.right")
                }
            }
            if file.text != nil && sourceShown {
                Picker(
                    selection: Binding(get: { language ?? "" }, set: { pickedLanguage = .some($0.isEmpty ? nil : $0) })
                ) {
                    Text("Plain Text").tag("")
                    ForEach(FileKind.languages, id: \.self) { Text(verbatim: FileKind.languageName($0)).tag($0) }
                } label: {
                    Label("Language", systemImage: "textformat")
                }
                .pickerStyle(.menu)
            }
            Section {
                Button {
                    handOff.start(.look)
                } label: {
                    Label("Quick Look", systemImage: "eye")
                }
                Button {
                    handOff.start(.open)
                } label: {
                    Label("Open", systemImage: "arrow.up.forward.app")
                }
                Button {
                    handOff.start(.share)
                } label: {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
            }
            .disabled(!online || handOff.busy != nil)
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("More"))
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
                            if quickLook { _ = await file.download() } else { handOff.start(.share) }
                        } else if file.hasMore {
                            await file.readMore()
                        } else {
                            await file.reload()
                        }
                    }
                }
                .buttonStyle(.coveTintedWords)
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
                OpenActionsRow(
                    look: { handOff.start(.look) }, open: { handOff.start(.open) },
                    share: { handOff.start(.share) }
                )
                .disabled(!online || handOff.busy != nil)
                Spacer()
            }
            .padding(CoveTheme.Space.s2)
        }
    }

}

struct SharedFile: Identifiable {
    let file: AttachmentPreviewFile
    var id: URL { file.url }
}

struct SharedFileSheet: UIViewControllerRepresentable {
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
        case .ambiguous: "Couldn't open the file: several files match this path"
        case .save: "Couldn't save the file"
        case .rateLimited: "Couldn’t save the file. Try again later."
        case .tooLarge: "This file is too large to save"
        case .writeDenied: "You don't have permission to save this file"
        case .readOnly: "This location is read-only. The file wasn't saved"
        case .offline: "The device is offline. The file wasn't saved"
        case .exists: "A file with that name already exists"
        }
    }
}

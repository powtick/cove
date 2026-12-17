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
    @State private var look: SharedFile?
    @State private var openIn: SharedFile?
    /// Preview or source, as switched in the menu; nil: the preview, or the source when opened at a line.
    @State private var showSource: Bool?
    /// The language picked in the menu (`.some(nil)`: plain text); nil: the one the file's name says.
    @State private var pickedLanguage: String??
    @State private var next: SessionFileLink?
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
    /// How the page shows this file (design/files.md §7), by the shared rules.
    private var kind: FileKind {
        FileKind.of(file.link.name, first: file.text?.lines.first, binary: file.binarySize != nil)
    }
    /// A rendered view needs the whole text: a file read in pages shows its source.
    private var rendered: Bool {
        file.text != nil && !file.hasMore && [.markdown, .csv, .tsv, .json, .html, .svg].contains(kind.view)
    }
    private var sourceShown: Bool { !rendered || (showSource ?? (file.link.line != nil)) }
    private var language: String? { pickedLanguage ?? kind.language }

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
                if sourceShown {
                    SessionFilePreview(file: file, text: content, language: language)
                } else {
                    renderedView(content.lines.joined(separator: "\n"))
                }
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
            } else {
                if file.editable {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Edit") { file.edit() }.disabled(!online || busy)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) { pageMenu }
            }
        }
        .navigationDestination(item: $next) { SessionFilePage(model: file.session, link: $0) }
        .sheet(item: $look) { QuickLookSheet(file: $0.file) }
        .background(OpenInPresenter(file: $openIn))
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
                    Task { if let copy = await file.download() { look = SharedFile(file: copy) } }
                } label: {
                    Label("Quick Look", systemImage: "eye")
                }
                Button {
                    Task { if let copy = await file.download() { openIn = SharedFile(file: copy) } }
                } label: {
                    Label("Open", systemImage: "arrow.up.forward.app")
                }
                .disabled(!FileKind.mayOpen(file.link.name))
                Button {
                    Task { await downloadAndShare() }
                } label: {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
            }
            .disabled(!online || file.downloading)
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("More"))
    }

    /// The rendered view for this kind of file; relative links in a document open from its own folder.
    @ViewBuilder
    private func renderedView(_ text: String) -> some View {
        switch kind.view {
        case .markdown:
            FileDocumentView(text: text, anchor: file.link.anchor) { link in
                let folder = (file.link.path as NSString).deletingLastPathComponent
                Task { if let target = await file.session.replyFile(link, base: folder) { next = target } }
            }
        case .csv, .tsv:
            FileTableView(table: FileFormats.table(text, separator: kind.view == .csv ? "," : "\t"))
        case .json:
            if let value = FileFormats.json(text) {
                FileJSONView(value: value)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    Text("This file isn’t valid JSON.").font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Button("Show Source") { showSource = true }.frame(minHeight: CoveTheme.Size.hit)
                }
                .padding(CoveTheme.Space.s2)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .html:
            VStack(spacing: 0) {
                Text("This preview doesn’t run scripts or load anything from the network.")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .padding(.vertical, CoveTheme.Space.s1)
                SafePageView(html: text)
            }
        case .svg:
            SafePageView(html: SafePageView.picture(svg: text))
        default:
            SessionFilePreview(file: file, text: file.text ?? SessionFileText(text), language: language)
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
                OpenActionsRow(
                    canOpen: FileKind.mayOpen(file.link.name),
                    look: { Task { if let copy = await file.download() { look = SharedFile(file: copy) } } },
                    open: { Task { if let copy = await file.download() { openIn = SharedFile(file: copy) } } },
                    share: { Task { await downloadAndShare() } }
                )
                .disabled(!online || file.downloading)
                Spacer()
            }
            .padding(CoveTheme.Space.s2)
        }
    }

    private func downloadAndShare() async {
        if let preview = await file.download() { share = SharedFile(file: preview) }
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
        case .save: "Couldn't save the file"
        case .tooLarge: "Files over 1 MB can't be saved"
        case .writeDenied: "You don't have permission to save this file"
        case .readOnly: "This location is read-only. The file wasn't saved"
        case .offline: "The device is offline. The file wasn't saved"
        case .exists: "A file with that name already exists"
        }
    }
}

import CoveKit
import QuickLook
import SwiftUI

/// A message's attachment as a file page (design/files.md §8): the copy sent with the message, read-only, from the
/// domain's hub, with the same views as a session file. It has no folder and no workspace: its links only scroll to
/// its own headings, and nothing beside it is read.
struct AttachmentFilePage: View {
    let download: @MainActor (String) async throws -> DownloadedFile
    let attachment: TimelineAttachment
    @State private var state: FileLoadState<Loaded> = .idle
    @State private var showSource: Bool?
    @State private var pickedLanguage: String??
    @State private var handOff: FileHandOff

    /// What the copy turned out to be: text for the views, or a file for the system's preview.
    enum Loaded {
        case text(String)
        case file(AttachmentPreviewFile, size: Int)
    }

    init(model: SessionDetailModel, attachment: TimelineAttachment) {
        self.init(attachment: attachment) { try await model.downloadAttachment(ref: $0) }
    }

    init(attachment: TimelineAttachment, download: @escaping @MainActor (String) async throws -> DownloadedFile) {
        self.download = download
        self.attachment = attachment
        _handOff = State(
            initialValue: FileHandOff(name: attachment.name) {
                guard let ref = attachment.ref, let file = try? await download(ref) else {
                    return nil
                }
                return try? await AttachmentPreviewFile.make(file.data, name: attachment.name)
            })
    }

    private var text: String? { if case .loaded(.text(let text)) = state { text } else { nil } }
    private var kind: FileKind {
        let binary: Bool = if case .loaded(.file) = state { true } else { false }
        return FileKind.of(
            attachment.name, first: text?.split(separator: "\n", maxSplits: 1).first.map(String.init), binary: binary)
    }
    private var rendered: Bool {
        text != nil && [.markdown, .csv, .tsv, .json, .html, .mermaid, .svg].contains(kind.view)
    }
    private var sourceShown: Bool { !rendered || showSource == true }
    private var language: String? { pickedLanguage ?? kind.language }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(CoveTheme.Colors.win)
            .navigationTitle(attachment.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .title) {
                    VStack(spacing: 0) {
                        Text(verbatim: attachment.name).font(CoveTheme.Typography.headline).lineLimit(1)
                            .truncationMode(.middle)
                        Text("Attachment").font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) { menu }
            }
            .fileHandOff(handOff)
            .task { if case .idle = state { await load() } }
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .idle, .loading:
            LoadingBarsView().padding(CoveTheme.Space.s2)
        case .failed:
            HStack {
                Text(
                    attachment.ref == nil
                        ? LocalizedStringKey("Attachment unavailable") : LocalizedStringKey("Download failed")
                )
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
                if attachment.ref != nil {
                    Button("Retry") { Task { await load() } }
                        .buttonStyle(.coveTintedWords)
                        .frame(minHeight: CoveTheme.Size.hit)
                }
            }
            .padding(CoveTheme.Space.s2)
        case .loaded(.text(let text)):
            if sourceShown {
                FileSourceView(text: text, language: language)
            } else {
                FileRenderedContent(text: text, kind: kind, onShowSource: { showSource = true })
            }
        case .loaded(.file(let file, let size)):
            if [.image, .pdf].contains(kind.view), QLPreviewController.canPreview(file.url as NSURL) {
                SystemFilePreview(file: file).id(file.url)
            } else {
                VStack(spacing: CoveTheme.Space.s2) {
                    Spacer()
                    Image(systemName: "doc").font(CoveTheme.Typography.largeTitle).foregroundStyle(
                        CoveTheme.Colors.text3)
                    Text(verbatim: attachment.name).font(CoveTheme.Typography.body)
                    Text(Int64(size), format: .byteCount(style: .file))
                        .font(CoveTheme.Typography.code).foregroundStyle(CoveTheme.Colors.text2)
                    OpenActionsRow(
                        look: { handOff.start(.look) }, open: { handOff.start(.open) },
                        share: { handOff.start(.share) }
                    )
                    .disabled(handOff.busy != nil)
                    Spacer()
                }
                .padding(CoveTheme.Space.s2)
            }
        }
    }

    private var menu: some View {
        Menu {
            if rendered {
                Toggle(isOn: Binding(get: { sourceShown }, set: { showSource = $0 })) {
                    Label("Source", systemImage: "chevron.left.forwardslash.chevron.right")
                }
            }
            if text != nil && sourceShown {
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
            .disabled(attachment.ref == nil || handOff.busy != nil)
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("More"))
    }

    /// Text when it is UTF-8 without NUL and not too big; otherwise a private copy for the system's preview.
    private func load() async {
        guard let ref = attachment.ref else {
            state = .failed
            return
        }
        state = .loading
        do {
            let file = try await download(ref)
            try Task.checkCancellation()
            let data = file.data
            if data.count <= FileFormats.attachmentTextBytes, !data.prefix(8192).contains(0),
                let text = String(data: data, encoding: .utf8),
                !FileKind.of(attachment.name).view.isBinaryView
            {
                state = .loaded(.text(text.replacingOccurrences(of: "\r\n", with: "\n")))
            } else {
                state = .loaded(
                    .file(try await AttachmentPreviewFile.make(data, name: attachment.name), size: data.count))
            }
        } catch {
            if !Task.isCancelled { state = .failed }
        }
    }
}

extension FileKind.View {
    /// Formats that are never read as text, whatever their bytes look like.
    fileprivate var isBinaryView: Bool { [.image, .pdf, .binary].contains(self) }
}

import CoveKit
import SwiftUI
import UIKit

/// File browser opened from the session toolbar.
struct SessionFilesView: View {
    let model: SessionDetailModel

    var body: some View {
        if let root = model.fileRoot {
            DirectoryPage(folder: SessionDirectory(session: model, path: root))
                .id(model.scopedID)
        } else {
            Text("Couldn't load files").foregroundStyle(CoveTheme.Colors.text2)
        }
    }
}

/// What a link in the conversation or a document leads to: a file's page, or a folder's “Files” page.
struct LinkedFilesPage: View {
    let model: SessionDetailModel
    let target: SessionLinkTarget

    var body: some View {
        switch target {
        case .file(let link): SessionFilePage(model: model, link: link)
        case .folder(let path): DirectoryPage(folder: SessionDirectory(session: model, path: path))
        }
    }
}

/// One folder; its folders and files are pushed from it. Back is the only way out of the first one.
struct DirectoryPage: View {
    @State var folder: SessionDirectory
    @State private var next: SessionDirectory?
    @State private var file: SessionFileLink?
    private var model: SessionDetailModel { folder.session }

    var body: some View {
        List {
            Group {
                if let failure = folder.failure {
                    notice(failure)
                }
                ForEach(folder.rows) { row in
                    entry(row)
                }
                if folder.loading {
                    LoadingBarsView()
                } else if folder.failure == nil && model.filesOnline {
                    if folder.hasNext {
                        Button("Load More") { Task { await folder.reload(more: true) } }
                            .buttonStyle(.covePlainTintedRow)
                            .frame(minHeight: CoveTheme.Size.hit)
                    } else if folder.rows.isEmpty {
                        Text(folder.onlyChanged ? "No changes" : "No files")
                            .foregroundStyle(CoveTheme.Colors.text2)
                    }
                }
            }
            .listRowBackground(CoveTheme.Colors.win)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.win)
        .navigationTitle(folder.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if folder.showsFilter {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await folder.toggleFilter() }
                    } label: {
                        Image(systemName: "line.3.horizontal.decrease")
                            .foregroundStyle(folder.onlyChanged ? CoveTheme.Colors.win : CoveTheme.Colors.text)
                            .coveIconFrame(CoveTheme.Size.hit)
                    }
                    .buttonStyle(.coveCircle)
                    .background(folder.onlyChanged ? CoveTheme.Colors.accent : .clear, in: Circle())
                    .glassEffect(.regular, in: Circle())
                    .accessibilityLabel("Only show changed files")
                    .accessibilityAddTraits(folder.onlyChanged ? .isSelected : [])
                    .disabled(!model.filesOnline)
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .navigationDestination(item: $next) { DirectoryPage(folder: $0) }
        .navigationDestination(item: $file) { SessionFilePage(model: model, link: $0) }
        .task(id: model.filesOnline) { await folder.appear() }
        .task(id: model.filesOnline) {
            await model.watchFile(folder.path) { await folder.reload() }
        }
        .onChange(of: model.fileSessionWorking) { _, running in
            if !running { Task { await folder.reload() } }
        }
    }

    private func notice(_ failure: SessionDirectory.Failure) -> some View {
        HStack {
            switch failure {
            case .load, .missing:
                Text(failure == .missing ? "Folder not found" : "Couldn't load files")
                Button("Retry") { Task { await folder.reload() } }
                    .buttonStyle(.coveTintedWords)
                    .frame(minHeight: CoveTheme.Size.hit)
            case .denied:
                Label("Access denied", systemImage: "lock")
            case .trash:
                if usesRecycleBin {
                    Text("Couldn't move the file to the Recycle Bin")
                } else {
                    Text("Couldn't move the file to the Trash")
                }
            }
        }
        .foregroundStyle(CoveTheme.Colors.text2)
    }

    private func entry(_ row: SessionFileRow) -> some View {
        let canTrash = folder.canTrash(row)
        return Button {
            if row.directory {
                Task { next = await folder.open(row) }
            } else {
                file = SessionFileLink(remotePath: row.path, platform: model.devicePlatform)
            }
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: row.directory ? "folder" : "doc")
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(verbatim: row.name)
                    .lineLimit(1).truncationMode(.middle)
                    .strikethrough(row.git == .d)
                Spacer(minLength: CoveTheme.Space.s1)
                if folder.locked(row) {
                    Image(systemName: "lock").accessibilityLabel("Access denied")
                } else if row.directory {
                    if row.hasChanges {
                        Circle().fill(CoveTheme.Colors.text3)
                            .frame(width: CoveTheme.Size.dotSmall, height: CoveTheme.Size.dotSmall)
                            .accessibilityLabel("Contains changes")
                    }
                    Image(systemName: "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                } else if let git = row.git {
                    Text(verbatim: git.rawValue)
                        .font(CoveTheme.Typography.footnote.monospaced())
                        .accessibilityLabel(git.spokenStatus)
                }
            }
            .font(CoveTheme.Typography.body)
            .foregroundStyle(color(row))
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .disabled(!folder.canOpen(row) || folder.opening)
        .listRowInsets(EdgeInsets(top: 0, leading: CoveTheme.Space.s2, bottom: 0, trailing: CoveTheme.Space.s2))
        .contextMenu {
            Button("Copy Path", systemImage: "doc.on.doc") { UIPasteboard.general.string = row.path }
            if canTrash { trashButton(row) }
        }
        .swipeActions {
            if canTrash { trashButton(row) }
        }
    }

    private func color(_ row: SessionFileRow) -> Color {
        if folder.locked(row) { return CoveTheme.Colors.text3 }
        switch row.git {
        case .a, .u: return CoveTheme.Colors.gitAdd
        case .m: return CoveTheme.Colors.gitMod
        case .d: return CoveTheme.Colors.text3
        default: return CoveTheme.Colors.text
        }
    }

    private func trashButton(_ row: SessionFileRow) -> some View {
        let title: LocalizedStringKey = usesRecycleBin ? "Move to Recycle Bin" : "Move to Trash"
        return Button(title, systemImage: "trash", role: .destructive) {
            Task { await folder.trash(row) }
        }
        .tint(CoveTheme.Colors.err)
    }

    /// Windows calls its trash the Recycle Bin.
    private var usesRecycleBin: Bool { DevicePath.isWindows(model.devicePlatform) }
}

extension FsListResult.ItemResult.Git {
    fileprivate var spokenStatus: Text {
        switch self {
        case .a: Text("Added")
        case .m: Text("Modified")
        case .d: Text("Deleted")
        case .u: Text("Untracked")
        default: Text(verbatim: rawValue)
        }
    }
}

import CoveKit
import SwiftUI

/// Browse the remote home directory one level at a time. The hub identifies previously imported folders.
struct ImportProjectView: View {
    @Bindable var model: NewSessionModel
    let path: String?
    let onChosen: () -> Void
    let onOpenFolder: (String) -> Void
    let onBack: () -> Void

    @State private var page: ImportFolderPage?
    @State private var folders: [DirectoryEntryItem] = []
    @State private var failure: SessionFailure?
    @State private var importing: String?
    @State private var loading = false

    var body: some View {
        List {
            if let page {
                Section {
                    Button {
                        importing = page.path
                    } label: {
                        Label("Use this folder", systemImage: "folder.badge.plus")
                            .foregroundStyle(page.imported ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                    }
                    .disabled(page.imported)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .listRowInsets(.vertical, 0)
                }
            }
            if let failure {
                Section {
                    FailureLine(failure: failure)
                        .listRowBackground(Color.clear)
                    if failure.action == .openFolder && page == nil {
                        Button("Retry") { Task { await load(after: nil) } }
                    }
                }
            }
            if let page {
                Section {
                    ForEach(folders) { folder in
                        folderRow(folder)
                    }
                    if folders.isEmpty {
                        Text("No subfolders")
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    if let next = page.next {
                        Button("Load more") {
                            Task { await load(after: next) }
                        }
                        .foregroundStyle(CoveTheme.Colors.text)
                    }
                } header: {
                    Text(verbatim: page.path)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
        .disabled(importing != nil || loading || model.device?.online != true)
        .errorMotion(failure != nil)
        .coveSheetList()
        .navigationTitle(
            page?.title ?? path.map { SessionPath.name($0, platform: model.device?.platform ?? .linux) } ?? ""
        )
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button(action: onBack) { Image(systemName: "chevron.backward") }
                    .accessibilityLabel("Back")
                    .disabled(importing != nil)
            }
        }
        .task(id: importing) {
            guard let importing else { return }
            let selectedDevice = deviceID
            let result = await model.importProject(path: importing)
            guard !Task.isCancelled, deviceID == selectedDevice else { return }
            failure = result
            self.importing = nil
            if result == nil { onChosen() }
        }
        .task {
            guard page == nil else { return }
            await load(after: nil)
        }
    }

    private var deviceID: String? { model.target?.deviceID }

    private func folderRow(_ folder: DirectoryEntryItem) -> some View {
        Button {
            if folder.isGitRepo {
                importing = folder.path
            } else {
                onOpenFolder(folder.path)
            }
        } label: {
            HStack(spacing: CoveTheme.Space.s1Half) {
                Image(systemName: folder.isGitRepo ? "arrow.triangle.branch" : "folder")
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(folder.name)
                    .foregroundStyle(folder.imported ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: CoveTheme.Space.s1)
                if folder.imported {
                    Text("Imported")
                        .foregroundStyle(CoveTheme.Colors.text3)
                } else if !folder.isGitRepo {
                    Image(systemName: "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .listRowInsets(.vertical, 0)
        .disabled(folder.imported)
        .accessibilityValue(folder.isGitRepo ? String(localized: "Git repository") : "")
    }

    private func load(after: String?) async {
        guard !loading, let deviceID else { return }
        loading = true
        defer { loading = false }
        do {
            let loaded = try await model.folders(deviceID: deviceID, path: path, after: after)
            guard !Task.isCancelled else { return }
            page = loaded
            folders = after == nil ? loaded.folders : folders + loaded.folders
            failure = nil
        } catch {
            guard !Task.isCancelled else { return }
            failure = SessionFailure(action: .openFolder, error: error, machine: model.machineName(for: deviceID))
        }
    }
}

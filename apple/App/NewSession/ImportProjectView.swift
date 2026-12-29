import CoveKit
import SwiftUI

/// Browse the selected device in place. The hub identifies previously imported folders.
struct ImportProjectView: View {
    @Bindable var model: NewSessionModel
    @Binding var browser: ImportFolderBrowser
    let onChosen: () -> Void
    let onBack: () -> Void

    @State private var failure: SessionFailure?
    @State private var importing: String?
    @State private var loading = false

    private var page: ImportFolderPage? { browser.page }
    private var showingDrives: Bool { browser.location == .thisPC }
    private var title: Text {
        if showingDrives { return Text("This PC") }
        let name = browser.path.map { SessionPath.name($0, platform: model.device?.platform ?? .linux) }
        return Text(verbatim: page?.title ?? name ?? "")
    }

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
                    .buttonStyle(.coveLabelRow)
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
                            .buttonStyle(.coveTintedRow)
                    }
                }
            }
            if let page {
                Section {
                    folderRows
                    if browser.rows.isEmpty {
                        Text("No subfolders")
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    if let next = page.next {
                        Button("Load more") {
                            Task { await load(after: next) }
                        }
                        .buttonStyle(.coveLabelRow)
                        .foregroundStyle(CoveTheme.Colors.text)
                    }
                } header: {
                    Text(verbatim: page.path)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            } else if showingDrives {
                Section { folderRows }
            }
        }
        .disabled(importing != nil || loading || model.device?.online != true)
        .errorMotion(failure != nil)
        .coveSheetList()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !showingDrives {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        if !browser.goUp() { onBack() }
                    } label: {
                        Image(systemName: "chevron.backward")
                    }
                    .accessibilityLabel("Back")
                    .disabled(importing != nil)
                }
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
            guard page == nil, !showingDrives else { return }
            await load(after: nil)
        }
    }

    private var deviceID: String? { model.target?.deviceID }

    private var folderRows: some View {
        ForEach(browser.rows) { folder in
            folderRow(folder)
        }
    }

    private func folderRow(_ folder: DirectoryEntryItem) -> some View {
        Button {
            if folder.isGitRepo {
                importing = folder.path
            } else {
                browser.enter(folder)
            }
        } label: {
            HStack(spacing: CoveTheme.Space.s1Half) {
                Image(
                    systemName: showingDrives ? "externaldrive" : folder.isGitRepo ? "arrow.triangle.branch" : "folder"
                )
                .foregroundStyle(CoveTheme.Colors.text2)
                Text(folder.name)
                    .foregroundStyle(folder.imported ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: CoveTheme.Space.s1)
                if folder.imported {
                    Text("Imported")
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                if !folder.isGitRepo {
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
        .disabled(!folder.isSelectable)
        .accessibilityValue(folder.isGitRepo ? String(localized: "Git repository") : "")
    }

    private func load(after: String?) async {
        guard !loading, !showingDrives, let deviceID else { return }
        let location = browser.location
        loading = true
        defer { loading = false }
        do {
            let loaded = try await model.folders(deviceID: deviceID, path: browser.path, after: after)
            guard !Task.isCancelled, browser.location == location, self.deviceID == deviceID else { return }
            browser.receive(loaded, appending: after != nil)
            failure = nil
        } catch {
            guard !Task.isCancelled, browser.location == location, self.deviceID == deviceID else { return }
            failure = SessionFailure(action: .openFolder, error: error, machine: model.machineName(for: deviceID))
        }
    }
}

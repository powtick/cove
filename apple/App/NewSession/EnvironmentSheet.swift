import CoveKit
import SwiftUI

/// One page pushed inside Choose Environment.
enum EnvironmentPage: Hashable {
    case project(String)
    case newWorktree(String)
}

/// Device changes take effect immediately. A final checkout or folder choice closes the sheet.
struct EnvironmentSheet: View {
    @Bindable var model: NewSessionModel
    /// An automation has a switch for a new worktree each time instead (modules.md §2).
    var offersNewWorktree = true
    var chooseAgent = false
    let onChosen: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var path: [EnvironmentPage] = []
    @State private var importBrowser: ImportFolderBrowser?
    @State private var query = ""
    @State private var atTop = true
    @State private var showSearch = false
    @State private var searching = false
    @State private var fittedHeight: CGFloat?
    @State private var heightSettled = false

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let browser = Binding($importBrowser) {
                    ImportProjectView(
                        model: model, browser: browser, onChosen: onChosen,
                        onBack: { importBrowser = nil }
                    )
                    .id(browser.wrappedValue.location)
                } else {
                    searchablePage
                        .navigationTitle("Choose Environment")
                        .navigationBarTitleDisplayMode(.inline)
                }
            }
            .toolbar {
                if chooseAgent && importBrowser == nil {
                    ToolbarItem(placement: .primaryAction) {
                        Menu {
                            NewSessionAgentPicker(model: model, chatOnly: true)
                        } label: {
                            Text(verbatim: model.agent?.name ?? String(localized: "Agent"))
                        }
                    }
                }
                if importBrowser == nil || importBrowser?.location == .thisPC {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            dismiss()
                        } label: {
                            Image(systemName: "xmark")
                        }
                        .accessibilityLabel("Close")
                    }
                }
            }
            .navigationDestination(for: EnvironmentPage.self) { page in
                switch page {
                case .project(let id):
                    ProjectCheckoutsPage(
                        model: model, projectID: id, onChosen: onChosen,
                        onNewWorktree: offersNewWorktree ? { path.append(.newWorktree(id)) } : nil)
                case .newWorktree(let id):
                    NewWorktreeFormView(model: model, projectID: id, onChosen: onChosen)
                }
            }
        }
        .presentationDetents(fittedHeight.map { [.height($0)] } ?? [.medium])
        .presentationContentInteraction(.scrolls)
        .presentationDragIndicator(.visible)
    }

    private var offline: Bool {
        !(model.device?.online ?? false)
    }

    // A short list otherwise opens with the search drawer already visible. Attach the
    // system field only after a pull so it never contributes to the opening height.
    @ViewBuilder private var searchablePage: some View {
        if showSearch {
            rootPage
                .searchable(
                    text: $query, isPresented: $searching, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: Text("Search")
                )  // design-lint: allow H13
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .onChange(of: searching) { _, active in
                    if !active {
                        query = ""
                        showSearch = false
                    }
                }
        } else {
            rootPage
                .simultaneousGesture(
                    DragGesture(minimumDistance: CoveTheme.Size.hit / 2)
                        .onChanged { drag in
                            let delta = drag.translation
                            guard atTop, delta.height > abs(delta.width) else { return }
                            showSearch = true
                        }
                )
                .accessibilityAction(named: Text("Search")) {
                    showSearch = true
                    searching = true
                }
        }
    }

    private struct Metrics: Equatable {
        let viewport: CGFloat
        let height: CGFloat
        let atTop: Bool
    }

    private var rootPage: some View {
        List {
            if query.isEmpty {
                browser
            } else {
                results
            }
        }
        .coveSheetList()
        .scrollBounceBehavior(.always, axes: .vertical)
        .onScrollGeometryChange(for: Metrics.self) { geometry in
            Metrics(
                viewport: geometry.containerSize.height,
                height: geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom,
                atTop: geometry.contentOffset.y + geometry.contentInsets.top <= CoveTheme.Size.hairline)
        } action: { _, measured in
            atTop = measured.atTop
            guard !heightSettled, measured.viewport > 0, measured.height > 0 else { return }
            heightSettled = true
            if measured.height > measured.viewport { fittedHeight = measured.height }
        }
    }

    @ViewBuilder private var browser: some View {
        let domains = model.topicDomains
        if domains.count > 1 {
            Section {
                Picker(
                    "Domain",
                    selection: Binding(get: { model.domainID }, set: { if let id = $0 { model.chooseDomain(id) } })
                ) {
                    ForEach(domains) { Text(verbatim: $0.record.name).tag(String?.some($0.id)) }
                }
            }
        }
        Section {
            devicePills
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
        }
        Section {
            let current = model.target?.place.projectID
            let locked = offline
            ForEach(projects) { project in
                projectRow(project, current: current == project.id, offline: locked)
            }
            Button {
                showSearch = false
                searching = false
                importBrowser = ImportFolderBrowser()
            } label: {
                Label("Import Project…", systemImage: "folder.badge.plus")
                    .foregroundStyle(offline ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
            }
            .buttonStyle(.coveLabelRow)
            .disabled(offline)
        } header: {
            Text("Projects")
        }
    }

    @ViewBuilder private var results: some View {
        let target = model.target
        let matches = model.world?.search(on: target?.deviceID ?? "", query: query) ?? []
        let disabled = offline
        if matches.isEmpty {
            Text("No results for “\(query)”")
                .foregroundStyle(CoveTheme.Colors.text2)
                .listRowBackground(Color.clear)
        } else {
            ForEach(matches) { match in
                let current = target?.place == match.id
                Button {
                    model.choose(match.id)
                    onChosen()
                } label: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "folder")
                        Text(verbatim: match.title)
                            .layoutPriority(1)
                            .foregroundStyle(disabled ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                        if match.running {
                            StatusDotView(state: .running, size: CoveTheme.Size.dotSmall)
                                .accessibilityLabel("A session is running")
                        }
                        if let detail = match.detail {
                            Text(verbatim: detail)
                                .font(CoveTheme.Typography.subheadline)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        Spacer(minLength: 0)
                        if current { Image(systemName: "checkmark") }
                    }
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.coveListRow)
                .listRowInsets(.vertical, 0)
                .disabled(disabled)
                .accessibilityAddTraits(current ? .isSelected : [])
            }
        }
    }

    private var projects: [NewSessionProject] {
        guard let world = model.world, let deviceID = model.target?.deviceID else { return [] }
        return world.projects(on: deviceID)
    }

    /// Pills in a row that scrolls sideways: online ones with an `ok` dot, offline ones hollow and not
    /// tappable; the current one filled (still filled, its text grey, when it is offline).
    private var devicePills: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: CoveTheme.Space.s1) {
                ForEach(model.world?.devices ?? []) { device in
                    let current = device.deviceID == model.target?.deviceID
                    Button {
                        model.chooseDevice(device.deviceID)
                    } label: {
                        HStack(spacing: CoveTheme.Space.s1) {
                            Circle()
                                .fill(device.online ? CoveTheme.Colors.ok : Color.clear)
                                .strokeBorder(device.online ? Color.clear : CoveTheme.Colors.text3)
                                .frame(width: CoveTheme.Size.dot, height: CoveTheme.Size.dot)
                            Text(device.deviceName)
                                .font(CoveTheme.Typography.subheadlineMedium)
                                .foregroundStyle(device.online ? CoveTheme.Colors.text : CoveTheme.Colors.text3)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, CoveTheme.Space.s1Half)
                        .frame(minHeight: CoveTheme.Size.chip)
                        .background(current ? CoveTheme.Colors.surface : CoveTheme.Colors.fill, in: Capsule())
                        .overlay {
                            if current {
                                Capsule().strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.stroke)
                            }
                        }
                    }
                    .buttonStyle(.covePill)
                    .disabled(!device.online)
                    .accessibilityAddTraits(current ? .isSelected : [])
                }
            }
        }
        // The pills line up with the group below and scroll out past its edges.
        .scrollClipDisabled()
    }

    private func projectRow(_ project: NewSessionProject, current: Bool, offline: Bool) -> some View {
        Button {
            if project.isGit {
                path.append(.project(project.id))
            } else {
                model.choose(.directory(projectID: project.id))
                onChosen()
            }
        } label: {
            HStack(spacing: CoveTheme.Space.s1Half) {
                Image(systemName: "folder")
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(project.name)
                    .foregroundStyle(offline ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: CoveTheme.Space.s1)
                if current {
                    Image(systemName: "checkmark")
                        .foregroundStyle(CoveTheme.Colors.text)
                }
                if project.isGit {
                    Image(systemName: "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .listRowInsets(.vertical, 0)
        .disabled(offline)
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}

/// Main checkout first, then the remaining worktrees in the order reported by the hub.
private struct ProjectCheckoutsPage: View {
    @Bindable var model: NewSessionModel
    let projectID: String
    let onChosen: () -> Void
    let onNewWorktree: (() -> Void)?

    var body: some View {
        let project = model.world?.project(projectID)
        List {
            if let main = project?.mainCheckout {
                Section {
                    checkoutRow(main) {
                        Text(main.displayBranch)
                            .foregroundStyle(CoveTheme.Colors.text)
                    }
                }
            }
            Section {
                ForEach(project?.worktrees ?? []) { checkout in
                    checkoutRow(checkout) {
                        HStack(spacing: CoveTheme.Space.s1) {
                            Text(checkout.name)
                                .layoutPriority(1)
                                .foregroundStyle(CoveTheme.Colors.text)
                                .lineLimit(1)
                            if checkout.running {
                                StatusDotView(state: .running, size: CoveTheme.Size.dotSmall)
                                    .accessibilityLabel("A session is running")
                            }
                            Spacer(minLength: CoveTheme.Space.s1)
                            if let branch = checkout.branch {
                                Text(branch)
                                    .font(CoveTheme.Typography.subheadline)
                                    .foregroundStyle(CoveTheme.Colors.text3)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                        }
                    }
                }
                if let onNewWorktree {
                    Button(action: onNewWorktree) {
                        Label("New Worktree…", systemImage: "plus")
                            .foregroundStyle(CoveTheme.Colors.text)
                    }
                    .buttonStyle(.coveLabelRow)
                }
            } header: {
                Text("Worktrees")
            }
        }
        .coveSheetList()
        .disabled(model.device?.online != true)
        .navigationTitle(project?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func checkoutRow<Content: View>(
        _ checkout: NewSessionCheckout,
        @ViewBuilder content: () -> Content
    ) -> some View {
        let place = NewSessionPlace.checkout(projectID: projectID, worktreeID: checkout.id)
        let current = model.target?.place == place
        return Button {
            model.choose(place)
            onChosen()
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                content()
                if current {
                    Spacer(minLength: CoveTheme.Space.s1)
                    Image(systemName: "checkmark")
                        .foregroundStyle(CoveTheme.Colors.text)
                }
            }
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .listRowInsets(.vertical, 0)
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}

import CoveKit
import SwiftUI

struct SessionListView: View {
    @Bindable var coordinator: AppCoordinator
    let domain: DomainModel
    let selectedSession: ScopedSessionID?
    @Binding var revealSession: ScopedSessionID?
    let onOpenSession: (ScopedSessionID) -> Void
    let onOpenNewSession: (NewSessionEntry) -> Void
    let onOpenModule: (HomeModuleDestination) -> Void
    let onOpenConnect: () -> Void
    let onSwitchDomain: (String) -> Void

    @ScaledMetric(relativeTo: .title2) private var moduleHeight = CoveTheme.Size.moduleRow
    @ScaledMetric(relativeTo: .title2) private var moduleIcon = CoveTheme.Size.moduleIcon
    @ScaledMetric(relativeTo: .title2) private var moduleDot = CoveTheme.Size.dotSmall
    @State private var search = SessionListSearch()
    @Environment(\.horizontalSizeClass) private var sizeClass
    @SceneStorage("home.expansion") private var expansion = Data()
    @State private var reorder = ProjectReorder()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visibleRows = Set<String>()
    @State private var renamingSessionID: ScopedSessionID?
    @State private var renameDraft = ""
    @State private var pageWidth: CGFloat = 0

    var body: some View {
        ZStack {
            CoveTheme.Colors.win.ignoresSafeArea()

            VStack(spacing: 0) {
                if let notice = domain.domainNotice, notice.isSaidOnHome {
                    DomainNoticeBannerView(
                        domainName: domain.record.name,
                        notice: notice,
                        onRetry: { Task { await coordinator.retryDomain(id: domain.id) } },
                        onPairAgain: { coordinator.requestPairing() }
                    )
                }

                if let notice = coordinator.unknownRequest, notice.domainID == domain.id {
                    UnknownRequestBannerView(
                        notice: notice,
                        onCheckStatus: {
                            Task {
                                if let created = await coordinator.checkUnknownRequest() {
                                    onOpenSession(created)
                                }
                            }
                        },
                        onDismiss: { coordinator.dismissUnknownRequest() }
                    )
                }

                if let error = coordinator.lastActionError {
                    HStack(spacing: CoveTheme.Space.s1) {
                        StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                        Text(error)
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.err)
                        Spacer()
                        Button {
                            coordinator.lastActionError = nil
                        } label: {
                            Image(systemName: "xmark")
                                .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                        }
                        .buttonStyle(.coveCircle)
                        .accessibilityLabel("Close")
                    }
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .background(CoveTheme.Colors.errBg)
                }

                sessionTreeList
            }
        }
        .measurePageWidth($pageWidth)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // A restored list can start below its lazy header without ever creating that row.
            if coordinator.appStore.isMultiDomain, !visibleRows.isEmpty, !visibleRows.contains(HomeListRow.header.id) {
                ToolbarItem(placement: .principal) {
                    domainMenu(compact: true)
                }
            }
        }
    }

    private var expanded: [String: Bool] {
        (try? JSONDecoder().decode([String: Bool].self, from: expansion)) ?? [:]
    }

    private func toggle(_ id: String, open: Bool) {
        guard search.query.isEmpty else { return }
        var next = expanded
        next[id] = !open
        guard let value = try? JSONEncoder().encode(next) else { return }
        // motion: Repository, branch expanding / collapsing (iPhone)
        withAnimation(reduceMotion ? nil : .default) { expansion = value }  // design-lint: allow H6 system List
    }

    private func open(_ entry: SessionListEntry) {
        if search.isSearching {
            dismissSessionKeyboard()
            search.finish(opening: entry.scopedID)
            if entry.archivedAt != nil { domain.archiveExpanded = true }
        }
        onOpenSession(entry.scopedID)
    }

    private var sessionTreeList: some View {
        let tree = coordinator.appStore.mergedSessionTree(retainedInPlace: coordinator.retainedEndedSessions)
        let saved = expanded
        let next = tree.expansion(saved: saved, revealing: search.result ?? revealSession)
        let rows = HomeListRow.build(
            tree: tree.filtered(query: search.query), coordinator: coordinator,
            isSearching: search.isSearching,
            searchQuery: search.query,
            isArchiveExpanded: domain.archiveExpanded, expanded: next.values, order: reorder.preview
        )
        let dragIndex = ProjectDragIndex(rows: rows)
        let canScroll = selectedSession == nil || sizeClass == .regular
        return ScrollViewReader { proxy in
            List(rows) { row in
                rowView(for: row)
                    .modifier(
                        ProjectDrag(
                            row: row, index: dragIndex, coordinator: coordinator,
                            reorder: reorder, filtered: !search.query.isEmpty)
                    )
                    .listRowInsets(insets(for: row))
                    .listRowSeparator(.hidden)
                    // A visibility modifier around the content hides its row traits from List.
                    // Track the row's background instead, leaving swipe actions on the content.
                    .listRowBackground(
                        CoveTheme.Colors.win
                            .onScrollVisibilityChange(threshold: 0.5) { visible in
                                if visible { visibleRows.insert(row.id) } else { visibleRows.remove(row.id) }
                            }
                            .onDisappear { visibleRows.remove(row.id) }
                    )
            }
            .onAppear {
                if let saved = domain.homeTopRow { proxy.scrollTo(saved, anchor: .top) }
            }
            .onChange(of: visibleRows) { _, visible in
                // Visibility callbacks can arrive after the idle phase. Ignore the outgoing domain and search results.
                guard !search.isSearching, coordinator.appStore.selectedDomainID == domain.id,
                    let first = rows.first(where: { visible.contains($0.id) })
                else { return }
                domain.homeTopRow = first.id
            }
            .onChange(of: canScroll ? search.result : nil, initial: true) { _, result in
                guard let result else { return }
                if let row = rows.first(where: { $0.sessionID == result }) {
                    proxy.scrollTo(row.id)
                }
                search.finish()
            }
        }
        .alert(
            "Remove project “\(reorder.actions.confirming?.repoName ?? "")”?",
            isPresented: Binding(
                get: { reorder.actions.confirming != nil },
                set: { if !$0 { reorder.actions.confirming = nil } })
        ) {
            Button("Remove", role: .destructive) {
                guard let repo = reorder.actions.beginRemoval() else { return }
                Task {
                    let failure = await coordinator.removeProject(repo)
                    reorder.actions.finishRemoval(repo, failure: failure)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The folder stays on disk. You can import it again.")
        }
        .onChange(of: next, initial: true) { _, next in
            if next.values != saved, let value = try? JSONEncoder().encode(next.values) { expansion = value }
            if next.revealed { revealSession = nil }
        }
        .onChange(of: domain.workspaces) { _, _ in
            if reorder.source == nil {
                reorder.preview = []
                reorder.candidate = nil
            }
        }
        .onChange(of: search.query) { _, _ in
            if reorder.source != nil { reorder.end(nil, coordinator: coordinator, reduced: reduceMotion) }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, CoveTheme.Size.row)
        .contentMargins(.bottom, CoveTheme.Size.fade, for: .scrollContent)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            SessionListBottomDock(
                search: $search,
                account: domain.account,
                showsUpdateDot: coordinator.appUpdate.state.showsSettingsDot,
                onNewSession: { onOpenNewSession(.home) },
                onOpenSettings: { onOpenModule(.settings) }
            )
            .background { CoveBottomFade() }
        }
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.win)
    }

    private func insets(for row: HomeListRow) -> EdgeInsets {
        var insets = EdgeInsets(top: 0, leading: CoveTheme.Space.s2, bottom: 0, trailing: CoveTheme.Space.s2)
        switch row {
        case .header:
            insets.top = CoveTheme.Space.s1
            insets.bottom = CoveTheme.Space.s1
        case .empty:
            insets.top = CoveTheme.Space.s4
            insets.bottom = CoveTheme.Space.s4
        case .devicesModule:
            insets.bottom = CoveTheme.Space.s2
        case .repo:
            insets.trailing = CoveTheme.Space.s1
        case .branch:
            insets.leading += CoveTheme.Space.indent
            insets.trailing = CoveTheme.Space.s1
        case .session:
            insets.leading += CoveTheme.Space.indent
        case .archiveHeader:
            insets.top = CoveTheme.Space.s2
        case .tasksModule, .archivedSession:
            break
        }
        return insets
    }

    @ViewBuilder private func rowView(for row: HomeListRow) -> some View {
        switch row {
        case .header:
            headerSection

        case .tasksModule(let hasFailure):
            moduleRow(.tasks, title: Text("Scheduled Tasks"), icon: "calendar.badge.clock", error: hasFailure)

        case .devicesModule(let hasError):
            moduleRow(.devices, title: Text("Devices"), icon: "macbook.and.iphone", error: hasError)

        case .empty:
            SessionListEmptyView(searchQuery: search.query) {
                onOpenNewSession(.home)
            }

        case .repo(let repo, let open):
            RepoHeaderRow(
                repo: repo, expanded: open, failure: reorder.actions.failures[repo.id],
                online: coordinator.deviceAvailable(domainID: repo.domainID, deviceID: repo.deviceID),
                toggle: { if !repo.branches.isEmpty { toggle(repo.id, open: open) } },
                create: {
                    onOpenNewSession(
                        .branch(
                            domainID: repo.domainID, deviceID: repo.deviceID,
                            workspaceID: repo.workspaceID, worktreeID: nil))
                }, remove: { reorder.actions.confirming = repo }, removing: reorder.actions.removing.contains(repo.id)
            )

        case .branch(let branch, let expanded):
            branchRow(branch: branch, expanded: expanded)

        case .session(let session):
            sessionRow(session: session)

        case .archiveHeader(let count):
            archiveHeaderRow(count: count)

        case .archivedSession(let entry):
            ArchivedSessionRow(
                entry: entry,
                onOpen: { open(entry) },
                onRestore: {
                    Task {
                        let resumed = await coordinator.quickResumeSession(entry.scopedID)
                        if !resumed && coordinator.unknownRequest == nil {
                            open(entry)
                        }
                    }
                }
            )
        }
    }

    @ViewBuilder
    private var headerSection: some View {
        if coordinator.appStore.isMultiDomain {
            domainMenu(compact: false)
        } else {
            Text("Sessions")
                .font(CoveTheme.Typography.largeTitle)
                .foregroundStyle(CoveTheme.Colors.text)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func moduleRow(_ destination: HomeModuleDestination, title: Text, icon: String, error: Bool) -> some View {
        Button {
            onOpenModule(destination)
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: icon)
                    .resizable()
                    .scaledToFit()
                    .frame(width: moduleIcon, height: moduleIcon)
                title
                    .font(CoveTheme.Typography.title2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if error {
                    StatusDotView(state: .error, size: moduleDot)
                }
            }
            .foregroundStyle(CoveTheme.Colors.text)
            .frame(minHeight: max(CoveTheme.Size.hit, moduleHeight))
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
    }

    private func branchRow(branch: BranchGroup, expanded: Bool) -> some View {
        BranchHeaderRow(
            branch: branch,
            isExpanded: expanded,
            online: coordinator.deviceAvailable(domainID: branch.domainID, deviceID: branch.deviceID),
            onToggle: { toggle(branch.id, open: expanded) },
            onNewSessionOnBranch: {
                onOpenNewSession(
                    .branch(
                        domainID: branch.domainID, deviceID: branch.deviceID,
                        workspaceID: branch.workspaceID, worktreeID: branch.worktreeID))
            }
        )
    }

    private func sessionRow(session: SessionListEntry) -> some View {
        SessionListRow(
            entry: session,
            isRenaming: renamingSessionID == session.scopedID,
            renameDraft: $renameDraft,
            isSelected: selectedSession == session.scopedID,
            onOpen: { open(session) },
            onStartRename: {
                renamingSessionID = session.scopedID
                renameDraft = session.title
            },
            onCommitRename: {
                let target = session.scopedID
                let newTitle = renameDraft
                renamingSessionID = nil
                Task { await coordinator.renameSession(target, to: newTitle) }
            },
            onNewHere: { onOpenNewSession(.session(session.scopedID)) },
            online: coordinator.deviceAvailable(domainID: session.scopedID.domainID, deviceID: session.deviceID),
            onClose: {
                Task { await coordinator.closeSession(session.scopedID) }
            }
        )
    }

    private func archiveHeaderRow(count: Int) -> some View {
        Button {
            domain.archiveExpanded.toggle()
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(String(localized: "Archive \(count)"))
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text3)
                Spacer()
                Image(systemName: domain.archiveExpanded ? "chevron.down" : "chevron.right")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .frame(minHeight: CoveTheme.Size.group)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
    }

    private func domainMenu(compact: Bool) -> some View {
        let cap: CGFloat =
            compact
            ? NavigationTitleWidth.cap(pageWidth: pageWidth, leading: sizeClass == .regular ? CoveTheme.Size.hit : 0)
            : .infinity
        return DomainSwitcherMenu(
            coordinator: coordinator, compact: compact, maxWidth: cap,
            onSwitch: onSwitchDomain, onJoin: onOpenConnect)
    }
}

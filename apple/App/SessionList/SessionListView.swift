import CoveKit
import SwiftUI

/// The home screen: one session list across every joined domain (components §1, modules §1), “Sessions” and More
/// (…) at the top, search and New Session at the bottom. The order and pins are this device's own
/// (`NavigationLayout`, kept by the coordinator); folds are kept per scene.
struct SessionListView: View {
    @Bindable var coordinator: AppCoordinator
    let selectedSession: ScopedSessionID?
    @Binding var revealSession: ScopedSessionID?
    let onOpenSession: (ScopedSessionID) -> Void
    let onOpenNewSession: (NewSessionEntry) -> Void
    let onOpenModule: (HomeModuleDestination) -> Void

    @State private var search = SessionListSearch()
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @SceneStorage("home.folds") private var foldData = Data()
    @State private var reorder = ListReorder()
    /// True while a finger is on a row's hold-to-lift gesture; it resets on its own when the system cancels the touch.
    @GestureState private var holding = false
    @State private var actions = ProjectActions()
    @State private var place: PlaceDetails?
    @State private var visibleRows = Set<String>()
    @State private var scrolling: Task<Void, Never>?

    var body: some View {
        ZStack {
            CoveTheme.Colors.win.ignoresSafeArea()
            VStack(spacing: 0) {
                banners
                sessionList
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // A restored list can start below its lazy header without ever creating that row.
            if !visibleRows.isEmpty, !visibleRows.contains(HomeListRow.header.id) {
                ToolbarItem(placement: .topBarTrailing) { moreMenu }
            }
        }
        .sheet(item: $place) { details in
            PlaceSheet(
                place: details,
                online: coordinator.deviceAvailable(
                    domainID: details.repo.group.domainID, deviceID: details.repo.group.deviceID),
                pinned: layout.pins.contains(details.repo.id),
                removing: actions.removing.contains(details.repo.id),
                newSession: { onOpenNewSession(newSessionEntry(details)) },
                openTerminal: onOpenSession,
                togglePin: { togglePin(details.repo) },
                remove: { actions.confirming = details.repo.group }
            )
        }
    }

    @ViewBuilder private var banners: some View {
        ForEach(coordinator.appStore.domains.filter { $0.domainNotice?.isSaidOnHome == true }) { domain in
            if let notice = domain.domainNotice {
                DomainNoticeBannerView(
                    domainName: domain.record.name,
                    notice: notice,
                    onRetry: { Task { await coordinator.retryDomain(id: domain.id) } },
                    onPairAgain: { coordinator.requestPairing() }
                )
            }
        }
        if let notice = coordinator.unknownRequest {
            UnknownRequestBannerView(
                notice: notice,
                onCheckStatus: {
                    Task {
                        if let created = await coordinator.checkUnknownRequest() { onOpenSession(created) }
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
    }

    private var layout: NavigationLayout { coordinator.navigationLayout }

    private var folds: [String: Bool] {
        (try? JSONDecoder().decode([String: Bool].self, from: foldData)) ?? [:]
    }

    private func saveFolds(_ values: [String: Bool]) {
        guard values != folds, let data = try? JSONEncoder().encode(values) else { return }
        // motion: Domain, device, repository, branch expanding / collapsing (iPhone)
        withAnimation(reduceMotion ? nil : .default) { foldData = data }  // design-lint: allow H6 system List
    }

    private func toggle(_ key: String, open: Bool) {
        guard search.query.isEmpty else { return }
        var next = folds
        next[key] = !open
        saveFolds(next)
    }

    private func save(_ next: NavigationLayout?) {
        guard let next else { return }
        coordinator.setNavigationLayout(next)
    }

    private func togglePin(_ repo: NavRepo) {
        let pinning = !layout.pins.contains(repo.id)
        save(layout.togglingPin(repo.id))
        if pinning {
            var next = folds
            next["pins"] = true
            saveFolds(next)
        }
        let message =
            pinning
            ? String(localized: "\(repo.group.repoName), pinned")
            : String(localized: "\(repo.group.repoName), unpinned")
        AccessibilityNotification.Announcement(message).post()
    }

    private func open(_ entry: SessionListEntry) {
        if search.isSearching {
            dismissSessionKeyboard()
            search.finish(opening: entry.scopedID)
            if entry.archivedAt != nil { coordinator.appStore.archiveExpanded = true }
        }
        onOpenSession(entry.scopedID)
    }

    private func newSessionEntry(_ details: PlaceDetails) -> NewSessionEntry {
        let group = details.repo.group
        return .branch(
            domainID: group.domainID, deviceID: group.deviceID, workspaceID: group.workspaceID,
            worktreeID: details.branch?.group.worktreeID)
    }

    private var sessionList: some View {
        let store = coordinator.appStore
        let tree = store.mergedSessionTree(retainedInPlace: coordinator.retainedEndedSessions)
        let layout = self.layout
        let full = SessionNavigation.build(sources: store.navigationSources, tree: tree, layout: layout)
        let nav =
            search.query.isEmpty
            ? full
            : SessionNavigation.build(
                sources: store.navigationSources, tree: tree, layout: layout, query: search.query)
        let revealed = full.revealing(search.result ?? revealSession, in: folds)
        let searching = !search.query.isEmpty
        let rows = HomeListRow.build(
            nav, expanded: revealed.values, archiveOpen: store.archiveExpanded, searching: searching)
        let navRows = rows.compactMap { if case .row(let row) = $0 { row } else { nil } }
        let canScroll = selectedSession == nil || sizeClass == .regular
        return ScrollViewReader { proxy in
            List(rows) { row in
                rowView(for: row, nav: nav, navRows: navRows)
                    .onGeometryChange(for: CGRect.self) {
                        $0.frame(in: .named(ListReorder.space))
                    } action: { frame in
                        reorder.frames[row.id] = frame
                    }
                    .opacity(reorder.lifted.contains(row.id) ? 0 : 1)
                    .offset(y: reorder.shifts[row.id] ?? 0)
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
            .coordinateSpace(.named(ListReorder.space))
            .scrollDisabled(reorder.lift != nil)
            .overlay(alignment: .topLeading) { liftedBlock(rows: rows, nav: nav, navRows: navRows) }
            .sensoryFeedback(.impact(weight: .light), trigger: reorder.lifts)
            .onAppear {
                if let saved = store.homeTopRow { proxy.scrollTo(saved, anchor: .top) }
            }
            .onChange(of: visibleRows) { _, visible in
                guard !search.isSearching, let first = rows.first(where: { visible.contains($0.id) }) else { return }
                store.homeTopRow = first.id
            }
            .onChange(of: canScroll ? search.result : nil, initial: true) { _, result in
                guard let result else { return }
                if let row = rows.first(where: { $0.sessionID == result }) { proxy.scrollTo(row.id) }
                search.finish()
            }
            .onChange(of: reorder.finger) { _, finger in
                edgeScroll(finger: finger, rows: rows, proxy: proxy)
            }
        }
        .onChange(of: revealed.values, initial: true) { _, values in
            if revealed.revealed {
                saveFolds(values)
                revealSession = nil
            }
        }
        .onChange(of: search.query) { _, _ in
            _ = reorder.end(commit: false, layout: layout, reduced: reduceMotion)
        }
        .onChange(of: holding) { _, holding in
            guard !holding else { return }
            // A lifted finger has dropped the block by now (`onEnded`); one the system took returns home.
            Task { @MainActor in _ = reorder.end(commit: false, layout: layout, reduced: reduceMotion) }
        }
        .alert(
            "Remove project “\(actions.confirming?.repoName ?? "")”?",
            isPresented: Binding(get: { actions.confirming != nil }, set: { if !$0 { actions.confirming = nil } })
        ) {
            Button("Remove", role: .destructive) {
                guard let repo = actions.beginRemoval() else { return }
                Task { actions.finishRemoval(repo, failure: await coordinator.removeProject(repo)) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The folder stays on disk. You can import it again.")
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, CoveTheme.Size.row)
        .contentMargins(.bottom, CoveTheme.Size.fade, for: .scrollContent)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            SessionListBottomDock(search: $search, onNewSession: { onOpenNewSession(.home) })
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
        case .row(.repo), .row(.branch):
            insets.leading += CoveTheme.Space.indent
            insets.trailing = CoveTheme.Space.s1
        case .row(.session):
            insets.leading += CoveTheme.Space.indent
        case .row(.archive):
            insets.top = CoveTheme.Space.s2
        case .row:
            break
        }
        return insets
    }

    @ViewBuilder private func rowView(for row: HomeListRow, nav: SessionNavigation, navRows: [NavigationRow])
        -> some View
    {
        switch row {
        case .header:
            HStack(alignment: .firstTextBaseline) {
                Text("Sessions")
                    .font(CoveTheme.Typography.largeTitle)
                    .foregroundStyle(CoveTheme.Colors.text)
                Spacer()
                moreMenu
            }
        case .empty:
            SessionListEmptyView(searchQuery: search.query) { onOpenNewSession(.home) }
        case .row(let item):
            navRow(item)
                .simultaneousGesture(dragGesture(for: item, nav: nav, navRows: navRows))
                .accessibilityActions {
                    if let up = ListReorder.step(item, by: -1, nav: nav, layout: layout) {
                        Button("Move Up") { step(item, to: up, nav: nav) }
                    }
                    if let down = ListReorder.step(item, by: 1, nav: nav, layout: layout) {
                        Button("Move Down") { step(item, to: down, nav: nav) }
                    }
                }
        }
    }

    @ViewBuilder private func navRow(_ row: NavigationRow) -> some View {
        switch row {
        case .pins(let expanded, let lead):
            SectionCaptionRow(
                title: String(localized: "Pinned"), pin: true, expanded: expanded, lead: lead,
                toggle: { toggle("pins", open: expanded) })
        case .domain(let domain, let expanded, let lead):
            SectionCaptionRow(title: domain.name, expanded: expanded, lead: lead) { toggle(row.id, open: expanded) }
        case .device(let device, let expanded, let lead):
            DeviceRow(device: device, expanded: expanded, lead: lead) {
                if !device.repos.isEmpty { toggle(row.id, open: expanded) }
            }
        case .repo(let repo, let expanded, let underPins):
            RepoRow(
                repo: repo, expanded: expanded, underPins: underPins, failure: actions.failures[repo.group.id],
                toggle: { if !repo.branches.isEmpty { toggle(row.id, open: expanded) } },
                details: { place = PlaceDetails(repo: repo, branch: nil) })
        case .branch(let branch, let repo):
            WorktreeRow(branch: branch, repo: repo) { place = PlaceDetails(repo: repo, branch: branch) }
        case .session(let entry, _, _, _):
            SessionListRow(
                entry: entry, isSelected: selectedSession == entry.scopedID, onOpen: { open(entry) },
                onClose: { Task { await coordinator.closeSession(entry.scopedID) } })
        case .archive(let count, let open):
            Button {
                coordinator.appStore.archiveExpanded.toggle()
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Text(String(localized: "Archive \(count)"))
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    Spacer()
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                .frame(minHeight: CoveTheme.Size.group)
                .contentShape(Rectangle())
            }
            .buttonStyle(.coveListRow)
        case .archived(let entry):
            ArchivedSessionRow(
                entry: entry,
                onOpen: { open(entry) },
                onRestore: {
                    Task {
                        let resumed = await coordinator.quickResumeSession(entry.scopedID)
                        if !resumed && coordinator.unknownRequest == nil { open(entry) }
                    }
                }
            )
        }
    }

    /// More (…): Devices, Scheduled Tasks, then Settings; red when a domain has a device error or an unseen failed
    /// run, amber when the app needs an update. The item with the problem names it as the menu's subtitle.
    private var moreMenu: some View {
        let updateDot = coordinator.appUpdate.state.showsSettingsDot
        let red = coordinator.hasDeviceModuleError || coordinator.hasFailedScheduledTask
        return Menu {
            Button {
                onOpenModule(.devices)
            } label: {
                Label("Devices", systemImage: "macbook.and.iphone")
                if coordinator.hasDeviceModuleError { Text("Device error") }
            }
            Button {
                onOpenModule(.tasks)
            } label: {
                Label("Scheduled Tasks", systemImage: "calendar.badge.clock")
                if coordinator.hasFailedScheduledTask { Text("A task run failed") }
            }
            Divider()
            Button {
                onOpenModule(.settings)
            } label: {
                Label("Settings", systemImage: "gearshape")
                if updateDot { Text("App update required") }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(CoveTheme.Typography.body)
                .foregroundStyle(CoveTheme.Colors.text)
                .coveIconFrame(CoveTheme.Size.hit)
                .background(.ultraThinMaterial, in: Circle())
                .overlay { Circle().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline) }
                .overlay(alignment: .topTrailing) {
                    if red || updateDot {
                        StatusDotView(state: red ? .error : .waiting, size: CoveTheme.Size.dotSmall)
                    }
                }
        }
        .accessibilityLabel("More")
    }

    // MARK: Reordering

    private func dragGesture(for row: NavigationRow, nav: SessionNavigation, navRows: [NavigationRow]) -> some Gesture {
        LongPressGesture(minimumDuration: CoveTheme.Delay.lift)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named(ListReorder.space)))
            .updating($holding) { _, holding, _ in holding = true }
            .onChanged { value in
                guard search.query.isEmpty, case .second(true, let drag) = value else { return }
                if reorder.lift == nil {
                    _ = reorder.begin(row, rows: navRows, nav: nav, layout: layout)
                }
                if let drag { reorder.move(to: drag.location.y, reduced: reduceMotion) }
            }
            .onEnded { _ in
                let moved = reorder.end(commit: true, layout: layout, reduced: reduceMotion)
                save(moved)
                if moved != nil { announce(row, nav: nav) }
            }
    }

    private func step(_ row: NavigationRow, to next: NavigationLayout, nav: SessionNavigation) {
        // motion: Reordering the session list (iPhone, iPad)
        withAnimation(reduceMotion ? nil : .easeOut(duration: CoveTheme.Motion.fast)) { save(next) }
        announce(
            row,
            nav: SessionNavigation.build(
                sources: coordinator.appStore.navigationSources,
                tree: coordinator.appStore.mergedSessionTree(retainedInPlace: coordinator.retainedEndedSessions),
                layout: next))
    }

    /// Says where a moved row is now: “harbor, 2 of 3”.
    private func announce(_ row: NavigationRow, nav: SessionNavigation) {
        guard let place = row.place(in: nav, layout: layout), let index = place.visible.firstIndex(of: place.id) else {
            return
        }
        let name: String =
            switch row {
            case .domain(let domain, _, _): domain.name
            case .device(let device, _, _): device.name
            case .repo(let repo, _, _): repo.group.repoName
            case .branch(let branch, _): branch.group.branch
            case .session(let entry, _, _, _): entry.title
            default: ""
            }
        AccessibilityNotification.Announcement(String(localized: "\(name), \(index + 1) of \(place.visible.count)"))
            .post()
    }

    /// The lifted block, drawn over the list where the finger has it: the same rows on one raised surface.
    @ViewBuilder private func liftedBlock(rows: [HomeListRow], nav: SessionNavigation, navRows: [NavigationRow])
        -> some View
    {
        if let lift = reorder.lift {
            let ids = Set(lift.spans[lift.from])
            VStack(spacing: 0) {
                ForEach(rows.filter { ids.contains($0.id) }) { row in
                    navRowBody(row).padding(insets(for: row))
                }
            }
            .background(CoveTheme.Colors.surface, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            .shadow(color: CoveTheme.Colors.shadow, radius: CoveTheme.Size.raisedShadow, y: CoveTheme.Size.stroke)
            .offset(y: lift.top)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    @ViewBuilder private func navRowBody(_ row: HomeListRow) -> some View {
        if case .row(let item) = row { navRow(item) }
    }

    /// Near the list's top or bottom edge the finger scrolls it, a row at a time while it stays there.
    private func edgeScroll(finger: CGFloat?, rows: [HomeListRow], proxy: ScrollViewProxy) {
        scrolling?.cancel()
        guard reorder.lift != nil, let finger else { return }
        let height = reorder.frames.values.map(\.maxY).max() ?? 0
        let up = finger < ListReorder.edge
        let down = finger > (visibleHeight ?? height) - ListReorder.edge
        guard up || down else { return }
        scrolling = Task {
            while !Task.isCancelled, reorder.lift != nil {
                let shown = rows.filter { visibleRows.contains($0.id) }
                let target =
                    up
                    ? shown.first.flatMap { first in rows.firstIndex { $0.id == first.id } }.map { $0 - 1 }
                    : shown.last.flatMap { last in rows.firstIndex { $0.id == last.id } }.map { $0 + 1 }
                guard let target, rows.indices.contains(target) else { return }
                // motion: Reordering the session list (iPhone, iPad)
                withAnimation(.linear(duration: CoveTheme.Motion.fast)) {
                    proxy.scrollTo(rows[target].id, anchor: up ? .top : .bottom)
                }
                try? await Task.sleep(for: .seconds(CoveTheme.Motion.fast))
                reorder.move(to: finger, reduced: reduceMotion)
            }
        }
    }

    private var visibleHeight: CGFloat? {
        reorder.frames.filter { visibleRows.contains($0.key) }.values.map(\.maxY).max()
    }
}

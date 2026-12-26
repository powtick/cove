import CoveKit
import SwiftUI

/// The home screen: one session list across the shown domains (components §1, modules §1). A narrow window has the
/// system's large title with the domain filter at the top left, search and New Session at the top right; a wide one
/// “Sessions”, the filter and More (…) at the top, search and New Session at the bottom. The order and pins are this device's own (`NavigationLayout`,
/// kept by the coordinator); folds are kept per scene.
struct SessionListView: View {
    @Bindable var coordinator: AppCoordinator
    /// Told from outside: the split view's sidebar column reports a compact width of its own.
    let wide: Bool
    let selectedSession: ScopedSessionID?
    @Binding var revealSession: ScopedSessionID?
    @Binding var foldData: Data
    let onOpenSession: (ScopedSessionID) -> Void
    let onOpenNewSession: (NewSessionEntry) -> Void
    let onOpenModule: (HomeModuleDestination) -> Void

    @State private var search = SessionListSearch()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var reorder = ListReorder()
    @State private var actions = ProjectActions()
    @State private var place: PlaceDetails?
    @State private var visibleRows = Set<String>()
    @State private var scrolling: Task<Void, Never>?
    /// The list went to its last place once; coming back from a page or another tab leaves it where it is.
    @State private var placed = false

    var body: some View {
        Group {
            if wide {
                ZStack {
                    CoveTheme.Colors.win.ignoresSafeArea()
                    VStack(spacing: 0) {
                        HomeBanners(coordinator: coordinator, onOpenSession: onOpenSession)
                        sessionList.modifier(WideHomeBars(search: $search, onNewSession: { onOpenNewSession(.home) }))
                    }
                }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    // A restored list can start below its lazy header without ever creating that row.
                    if !visibleRows.isEmpty, !visibleRows.contains(HomeListRow.header.id) {
                        if coordinator.appStore.hasDomainFilter {
                            ToolbarItem(placement: .topBarTrailing) { filterButton }
                                .sharedBackgroundVisibility(.hidden)
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            HomeMoreMenu(coordinator: coordinator, onOpenModule: onOpenModule)
                        }
                    }
                }
            } else {
                sessionList
                    .safeAreaInset(edge: .top, spacing: 0) {
                        VStack(spacing: 0) { HomeBanners(coordinator: coordinator, onOpenSession: onOpenSession) }
                            .background(CoveTheme.Colors.win)
                    }
                    .modifier(
                        NarrowHomeBars(
                            coordinator: coordinator, search: $search, onNewSession: { onOpenNewSession(.home) }))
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
                togglePin: { togglePin(details.repo) },
                remove: { actions.confirming = details.repo.group }
            )
        }
    }

    private var filterButton: some View {
        DomainFilterMenu(coordinator: coordinator)
            .frame(width: CoveTheme.Size.domainGroup, height: CoveTheme.Size.domainGroup)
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
        guard search.needle.isEmpty else { return }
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
            search.needle.isEmpty
            ? full
            : SessionNavigation.build(
                sources: store.navigationSources, tree: tree, layout: layout, query: search.needle)
        let revealed = full.revealing(search.result ?? revealSession, in: folds)
        let searching = !search.needle.isEmpty
        let rows = HomeListRow.build(
            nav, expanded: revealed.values, archiveOpen: store.archiveExpanded, searching: searching,
            single: store.shownDomains.count == 1, titled: wide,
            elsewhere: store.hitsElsewhere(search.needle).map {
                .init(id: $0.domain.id, name: $0.domain.record.name, count: $0.count)
            })
        let navRows = rows.compactMap { if case .row(let row) = $0 { row } else { nil } }
        let canScroll = selectedSession == nil || wide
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
                guard !placed else { return }
                placed = true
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
        case .elsewhere:
            insets.top = CoveTheme.Space.s2
        case .row(.repo), .row(.branch), .row(.session):
            insets.leading += CoveTheme.Space.indent
        case .row(.device):
            // The device slot keeps its gap above the row, outside the row's touch area.
            insets.top = CoveTheme.Size.device - CoveTheme.Size.hit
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
                // The filter follows More's middle, not the baseline of the characters inside its circles.
                let filtering = coordinator.appStore.hasDomainFilter
                HomeMoreMenu(coordinator: coordinator, onOpenModule: onOpenModule)
                    .padding(.leading, filtering ? CoveTheme.Size.domainGroup + CoveTheme.Space.s1 : 0)
                    .overlay(alignment: .leading) { if filtering { filterButton } }
            }
        case .empty:
            SessionListEmptyView(searchQuery: search.needle) { onOpenNewSession(.home) }
        case .elsewhere(let hits):
            Text("\(hits.count) more in \(hits.name)")
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .row(let item):
            navRow(item)
                // A lifted row's buttons are off, so the finger lifting where it pressed (or dragging back there)
                // opens and folds nothing; the next tap works again.
                .disabled(reorder.lift != nil)
                .gesture(
                    LiftDragGesture(
                        enabled: search.needle.isEmpty,
                        minimumDuration: CoveTheme.Delay.lift,
                        onBegan: {
                            guard search.needle.isEmpty, reorder.lift == nil else { return }
                            _ = reorder.begin(item, rows: navRows, nav: nav, layout: layout)
                        },
                        onChanged: { y in
                            if reorder.lift != nil { reorder.move(to: y, reduced: reduceMotion) }
                        },
                        onEnded: {
                            guard let moved = reorder.end(commit: true, layout: layout, reduced: reduceMotion) else {
                                return
                            }
                            save(moved)
                            announce(item, in: moved)
                        },
                        onCancelled: {
                            _ = reorder.end(commit: false, layout: layout, reduced: reduceMotion)
                        }
                    )
                )
                .accessibilityActions {
                    // Search lists only matches: nothing moves until it ends.
                    if search.needle.isEmpty, let up = ListReorder.step(item, by: -1, nav: nav, layout: layout) {
                        Button("Move Up") { step(item, to: up) }
                    }
                    if search.needle.isEmpty, let down = ListReorder.step(item, by: 1, nav: nav, layout: layout) {
                        Button("Move Down") { step(item, to: down) }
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
                toggle: { toggle(row.id, open: expanded) },
                details: { place = PlaceDetails(repo: repo, branch: nil) })
        case .branch(let branch, let repo, let expanded):
            WorktreeRow(
                branch: branch, repo: repo, expanded: expanded,
                toggle: { toggle(row.id, open: expanded) },
                details: { place = PlaceDetails(repo: repo, branch: branch) })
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

    // MARK: Reordering

    private func step(_ row: NavigationRow, to next: NavigationLayout) {
        // motion: Reordering the session list (iPhone, iPad)
        withAnimation(reduceMotion ? nil : .easeOut(duration: CoveTheme.Motion.fast)) { save(next) }
        announce(row, in: next)
    }

    /// Says where a moved row is now in the layout it moved to: “harbor, 2 of 3”.
    private func announce(_ row: NavigationRow, in layout: NavigationLayout) {
        let nav = SessionNavigation.build(
            sources: coordinator.appStore.navigationSources,
            tree: coordinator.appStore.mergedSessionTree(retainedInPlace: coordinator.retainedEndedSessions),
            layout: layout)
        guard let place = row.place(in: nav, layout: layout), let index = place.visible.firstIndex(of: place.id) else {
            return
        }
        let name: String =
            switch row {
            case .domain(let domain, _, _): domain.name
            case .device(let device, _, _): device.name
            case .repo(let repo, _, _): repo.group.repoName
            case .branch(let branch, _, _): branch.group.branch
            case .session(let entry, _, _, _): entry.displayTitle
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
            let lifted = rows.filter { ids.contains($0.id) }
            VStack(spacing: 0) {
                ForEach(lifted) { row in
                    navRowBody(row).padding(liftedInsets(row, first: row.id == lifted.first?.id))
                }
            }
            .background(CoveTheme.Colors.surface, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            .shadow(color: CoveTheme.Colors.shadow, radius: CoveTheme.Size.raisedShadow, y: CoveTheme.Size.stroke)
            .offset(y: lift.top)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    /// A lifted row's insets: the block starts at its first row's content, the gaps between its rows kept.
    private func liftedInsets(_ row: HomeListRow, first: Bool) -> EdgeInsets {
        var inset = insets(for: row)
        if first { inset.top = 0 }
        return inset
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
                withAnimation(reduceMotion ? nil : .linear(duration: CoveTheme.Motion.fast)) {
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

import CoveKit
import SwiftUI

/// The inbox (design/inbox.md §5), a tab of a narrow window and one side of a wide one's sidebar: what waits for the
/// user, a row each, by what it came from.
struct InboxView: View {
    let coordinator: AppCoordinator
    let wide: Bool
    /// The session on screen beside the list.
    let selected: ScopedSessionID?
    let onOpenModule: (HomeModuleDestination) -> Void
    let onOpen: (InboxItem) -> Void
    let onOpenSession: (ScopedSessionID) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let conversation: (ScopedSessionID) -> AnyView
    @State private var jump: InboxItem?
    @State private var request: InboxItem?
    @State private var eventJump: ScopedSessionID?

    private var inbox: InboxModel { coordinator.inbox }

    var body: some View {
        let page = inbox.page
        let shown = page.groups.flatMap(\.rows).map(\.id)
        List {
            Section { InboxFilters(coordinator: coordinator, page: page) }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
            if page.groups.isEmpty { InboxEmpty(tab: inbox.tab, source: inbox.source) }
            ForEach(page.groups) { group in
                Section {
                    if group.source == .topics {
                        ForEach(group.topics) { topic in
                            topicRow(topic)
                            if inbox.unfolded.contains(topic.id) { rows(topic.rows, inside: true) }
                        }
                    } else {
                        rows(group.rows, inside: false)
                    }
                } header: {
                    Text(group.source.title)
                }
            }
            if page.elsewhere > 0 {
                Section {
                    Button("\(page.elsewhere) more in other domains") { coordinator.setDomainFilter(nil) }
                        .buttonStyle(.coveLabelRow)
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .listRowBackground(Color.clear)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(CoveTheme.Space.s1Half)
        .contentMargins(.top, wide ? CoveTheme.Space.s1 : nil, for: .scrollContent)
        // motion: An inbox row going or coming
        .animation(reduceMotion ? nil : .default, value: shown)  // design-lint: allow H6 system List
        .modifier(InboxFailure(inbox: inbox))
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                HomeBanners(coordinator: coordinator, onOpenSession: onOpenSession)
                if wide {
                    WideSideHead(title: "Inbox", coordinator: coordinator, onOpenModule: onOpenModule)
                        .padding(.horizontal, CoveTheme.Space.s2)
                }
            }
            .background(wide ? CoveTheme.Colors.win : Color(.systemGroupedBackground))
        }
        .modifier(InboxBars(coordinator: coordinator, wide: wide))
        .sheet(
            item: $request,
            onDismiss: {
                if let eventJump {
                    self.eventJump = nil
                    onOpenSession(eventJump)
                }
                if let item = jump {
                    jump = nil
                    onOpen(item)
                }
            }
        ) { item in
            if item.event != nil, let plugin = item.plugin,
                let domain = coordinator.appStore.domain(id: item.id.domainID)
            {
                NavigationStack {
                    EventCardView(
                        coordinator: coordinator,
                        model: PluginEventCard(
                            coordinator: coordinator, domain: domain, plugin: plugin, id: item.request),
                        fallback: item.title,
                        onJump: { id in
                            eventJump = id
                            request = nil
                        })
                }
            } else {
                PluginDecision(
                    item: item, coordinator: coordinator, conversation: conversation,
                    onJump: {
                        jump = item
                        request = nil
                    })
            }
        }
        .onChange(of: inbox.notifiedApproval, initial: true) { _, _ in
            openNotified(coordinator.appStore.inboxItems)
        }
        .onChange(of: coordinator.appStore.inboxItems) { _, items in
            openNotified(items)
            if let request, request.event == nil,
                !items.contains(where: {
                    $0.id == request.id && $0.kind == request.kind && $0.request == request.request
                })
            {
                self.request = nil
            }
        }
    }

    private func openNotified(_ items: [InboxItem]) {
        guard let id = inbox.notifiedApproval,
            let item = items.first(where: { $0.id == id && ($0.pluginRequest || $0.event != nil) })
        else { return }
        inbox.notifiedApproval = nil
        request = item
    }

    private func rows(_ rows: [InboxPage.Row], inside: Bool) -> some View {
        ForEach(rows) { row in
            InboxRow(
                item: row.item, coordinator: coordinator, moved: row.moved, reachable: reachable(row.item),
                inside: inside, inbox: inbox
            ) {
                if row.item.pluginRequest || row.item.event != nil { request = row.item } else { onOpen(row.item) }
            }
            .listRowBackground(
                row.item.session != nil && row.item.session == selected ? CoveTheme.Colors.sel : nil)
        }
    }

    /// While its hub is out of reach nothing can be asked of it.
    private func reachable(_ item: InboxItem) -> Bool {
        coordinator.appStore.domain(id: item.id.domainID)?.isReachable == true
    }

    /// A topic's line over its own rows: its domain's logo while several are shown, and how many it has, red while one
    /// of them failed.
    private func topicRow(_ topic: InboxPage.Topic) -> some View {
        let open = inbox.unfolded.contains(topic.id)
        let store = coordinator.appStore
        let name = store.topic(topic.id)?.name ?? ""
        return Button {
            // motion: Device, repository, branch expanding / collapsing (iPhone)
            withAnimation(reduceMotion ? nil : .default) { inbox.fold(topic.id) }  // design-lint: allow H6 system List
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Group {
                    if store.shownDomains.count > 1, let domain = store.domain(id: topic.id.domainID) {
                        DomainMark(coordinator: coordinator, domain: domain, size: CoveTheme.Size.icon)
                    } else {
                        Image(systemName: "list.bullet.indent").foregroundStyle(CoveTheme.Colors.text2)
                    }
                }
                .frame(minWidth: CoveTheme.Size.icon)
                Text(verbatim: name).foregroundStyle(CoveTheme.Colors.text).lineLimit(2)
                Spacer(minLength: CoveTheme.Space.s1)
                if topic.count > 0 {
                    Text(verbatim: "\(topic.count)")
                        .monospacedDigit()
                        .foregroundStyle(topic.failed ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
                }
                ListChevron(open: open)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .accessibilityLabel(Text(verbatim: name))
        .accessibilityValue(
            Text(verbatim: "\(topic.count), ")
                + Text(open ? String(localized: "Expanded") : String(localized: "Collapsed"))
        )
        .accessibilityIdentifier("inbox-topic")
    }
}

extension InboxItem.Source {
    var title: LocalizedStringKey {
        switch self {
        case .sessions: "Sessions"
        case .topics: "Topics"
        case .plugins: "Plugins"
        case .automations: "Automations"
        }
    }

    var name: String {
        switch self {
        case .sessions: String(localized: "Sessions")
        case .topics: String(localized: "Topics")
        case .plugins: String(localized: "Plugins")
        case .automations: String(localized: "Automations")
        }
    }
}

/// The page's bars: a narrow window's large title with the domain filter at the top left; a wide one has its head in
/// the list's own.
private struct InboxBars: ViewModifier {
    let coordinator: AppCoordinator
    let wide: Bool

    func body(content: Content) -> some View {
        if wide {
            content.navigationBarTitleDisplayMode(.inline)
        } else {
            content
                .navigationTitle("Inbox")
                .navigationBarTitleDisplayMode(.large)
                .toolbar { DomainFilterItem(coordinator: coordinator) }
        }
    }
}

/// Which source and which tab the page shows, each with how many it has.
private struct InboxFilters: View {
    let coordinator: AppCoordinator
    let page: InboxPage

    var body: some View {
        @Bindable var inbox = coordinator.inbox
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            Menu {
                Picker("Type", selection: $inbox.source) {
                    Text("All Types").tag(InboxItem.Source?.none)
                    ForEach(sources, id: \.self) { source in
                        Text(verbatim: counted(source.name, page.sources[source])).tag(InboxItem.Source?.some(source))
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    if let source = inbox.source { Text(source.title) } else { Text("All Types") }
                    Image(systemName: "chevron.down").font(CoveTheme.Typography.footnote)
                }
                .lineLimit(1)
                .modifier(FilterFace(strong: inbox.source != nil))
            }
            .menuOrder(.fixed)
            .accessibilityLabel("Type")
            .accessibilityValue(Text(verbatim: inbox.source?.name ?? String(localized: "All Types")))
            .accessibilityIdentifier("inbox-type")
            // English is too long for its numbers in a sidebar.
            ViewThatFits(in: .horizontal) {
                tabs($inbox.tab, page.tabs)
                tabs($inbox.tab, [:])
            }
        }
        .buttonStyle(.plain)
    }

    private func tabs(_ tab: Binding<InboxItem.Tab>, _ counts: [InboxItem.Tab: Int]) -> some View {
        Picker("Inbox", selection: tab) {
            ForEach(InboxItem.Tab.allCases, id: \.self) { tab in
                Text(verbatim: counted(tab.name, counts[tab])).tag(tab)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .accessibilityIdentifier("inbox-tabs")
    }

    private var sources: [InboxItem.Source] {
        let store = coordinator.appStore
        return InboxItem.Source.allCases.filter { source in
            switch source {
            case .sessions: true
            case .topics: store.hasTopics
            case .plugins: store.hasModule(.plugins)
            case .automations: store.hasModule(.automations)
            }
        }
    }

    private func counted(_ name: String, _ count: Int?) -> String {
        guard let count, count > 0 else { return name }
        return "\(name) \(count)"
    }
}

extension InboxItem.Tab {
    fileprivate var name: String {
        switch self {
        case .todo: String(localized: "Needs Action")
        case .unread: String(localized: "Unread")
        case .later: String(localized: "Later")
        }
    }
}

private struct InboxEmpty: View {
    let tab: InboxItem.Tab
    let source: InboxItem.Source?

    var body: some View {
        Text(verbatim: sentence)
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(maxWidth: .infinity)
            .padding(.vertical, CoveTheme.Space.s4)
            .listRowBackground(Color.clear)
    }

    private var sentence: String {
        let none =
            switch tab {
            case .todo: String(localized: "Nothing needs action")
            case .unread: String(localized: "Nothing unread")
            case .later: String(localized: "Nothing put off")
            }
        return source.map { String(localized: "\(none) in \($0.name)") } ?? none
    }
}

private struct InboxFailure: ViewModifier {
    let inbox: InboxModel

    func body(content: Content) -> some View {
        content.alert(
            Text(verbatim: inbox.failure?.sentence ?? ""),
            isPresented: Binding(get: { inbox.failure != nil }, set: { if !$0 { inbox.failure = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(verbatim: inbox.failure?.details ?? "")
        }
    }
}

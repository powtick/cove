import CoveKit
import SwiftUI

/// The topics of the shown domains (design/topics.md §8), a card each: the first tab of a narrow window, and one side
/// of a wide one's sidebar. Tapping a card goes right to its main session.
struct TopicsView: View {
    let coordinator: AppCoordinator
    let wide: Bool
    /// The topic on screen beside the list.
    let selected: ScopedTopicID?
    let routes: TopicRoutes
    let onOpenModule: (HomeModuleDestination) -> Void
    let onOpenSession: (ScopedSessionID) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var more: TopicEntry?
    @State private var showsOver = false
    @State private var asked: TopicActions.Ask?

    var body: some View {
        let store = coordinator.appStore
        let topics = store.topicList(layout: coordinator.navigationLayout)
        let members = Dictionary(
            grouping: store.shownDomains.flatMap(\.sessionListEntries).filter { $0.topic != nil }, by: \.topic)
        let over = topics.ended
        List {
            if topics.live.isEmpty && over.isEmpty {
                NoTopicsYet(coordinator: coordinator, start: routes.start, make: routes.make)
            }
            if !topics.live.isEmpty {
                Section {
                    ForEach(topics.live.enumerated(), id: \.element.id) { index, topic in
                        card(topic, members[topic.id] ?? [])
                            .accessibilityActions {
                                if index > 0 {
                                    Button("Move Up") { move(topics, from: index, to: index - 1) }
                                }
                                if index + 1 < topics.live.count {
                                    Button("Move Down") { move(topics, from: index, to: index + 1) }
                                }
                            }
                    }
                    .onMove { source, destination in
                        guard let from = source.first, source.count == 1 else { return }
                        move(topics, from: from, to: destination > from ? destination - 1 : destination)
                    }
                }
            }
            if !over.isEmpty {
                Section {
                    Button {
                        showsOver.toggle()
                    } label: {
                        HStack(spacing: CoveTheme.Space.s1) {
                            Text("Ended")
                            Text(verbatim: "\(over.count)").foregroundStyle(CoveTheme.Colors.text3).monospacedDigit()
                            ListChevron(open: showsOver)
                        }
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.coveLabelRow)
                    .accessibilityValue(showsOver ? String(localized: "Expanded") : String(localized: "Collapsed"))
                    .listRowBackground(Color.clear)
                }
                if showsOver {
                    Section { ForEach(over) { topic in card(topic, members[topic.id] ?? []) } }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listRowSpacing(CoveTheme.Space.s1Half)
        .listSectionSpacing(CoveTheme.Space.s1Half)
        .confirmationDialog(
            Text(verbatim: more?.name ?? ""),
            isPresented: Binding(get: { more != nil }, set: { if !$0 { more = nil } }),
            presenting: more
        ) { topic in
            TopicMenuItems(topic: topic, asked: $asked, routes: routes).options
        }
        .modifier(TopicActions(coordinator: coordinator, asked: $asked))
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                HomeBanners(coordinator: coordinator, onOpenSession: onOpenSession)
                if wide {
                    WideSideHead(title: "Topics", coordinator: coordinator, onOpenModule: onOpenModule)
                        .padding(.horizontal, CoveTheme.Space.s2)
                }
            }
            .background(wide ? CoveTheme.Colors.win : Color(.systemGroupedBackground))
        }
        .modifier(TopicsBars(coordinator: coordinator, wide: wide, onNew: routes.start))
    }

    private func move(_ topics: TopicList, from index: Int, to slot: Int) {
        guard let layout = coordinator.navigationLayout.moving(topics.place(at: index), to: slot) else { return }
        if reduceMotion {
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { coordinator.setNavigationLayout(layout) }
        } else {
            coordinator.setNavigationLayout(layout)
        }
        let name = topics.live[index].name
        AccessibilityNotification.Announcement(String(localized: "\(name), \(slot + 1) of \(topics.live.count)")).post()
    }

    private func card(_ topic: TopicEntry, _ sessions: [SessionListEntry]) -> some View {
        let shape = RoundedRectangle(cornerRadius: CoveTheme.Radius.group)
        let current = wide && selected == topic.id
        return Button {
            routes.open(topic)
        } label: {
            TopicCard(
                coordinator: coordinator, topic: topic, sessions: sessions,
                named: coordinator.appStore.shownDomains.count > 1
            )
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1Half)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
        }
        .buttonStyle(.coveCell(selected: current))
        .background(Color(.secondarySystemGroupedBackground))
        .clipShape(shape)
        .contentShape(.dragPreview, shape)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Dissolve", systemImage: "rectangle.stack.badge.minus") { asked = .dissolve(topic) }
                .tint(CoveTheme.Colors.err)
                .accessibilityLabel("Dissolve Topic")
            Button("Replace Main", systemImage: "arrow.triangle.2.circlepath") { routes.replaceMain(topic) }
                .tint(CoveTheme.Colors.text2)
                .accessibilityLabel("Replace Main Session")
            Button("More", systemImage: "ellipsis") { more = topic }
        }
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier("topic-card")
    }
}

/// The page's bars: a narrow window's large title with the domain filter at the top left and “+” at the top right; a
/// wide one's button at the bottom.
private struct TopicsBars: ViewModifier {
    let coordinator: AppCoordinator
    let wide: Bool
    let onNew: () -> Void

    func body(content: Content) -> some View {
        if wide {
            content
                .navigationBarTitleDisplayMode(.inline)
                .safeAreaInset(edge: .bottom, alignment: .trailing, spacing: 0) {
                    FloatingCapsuleButton(title: "New Topic", systemImage: "plus", action: onNew)
                        .padding(CoveTheme.Space.s2)
                        .accessibilityIdentifier("new-topic")
                }
        } else {
            content
                .navigationTitle("Topics")
                .navigationBarTitleDisplayMode(.large)
                .toolbar {
                    DomainFilterItem(coordinator: coordinator)
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("New Topic", systemImage: "plus", action: onNew)
                            .accessibilityIdentifier("new-topic")
                    }
                }
        }
    }
}

/// A topic: its domain's logo while several are shown, its name and mark; then the agents at work in it, the main one
/// on a disc; and which session waits or failed, when it is not the main one.
private struct TopicCard: View {
    let coordinator: AppCoordinator
    let topic: TopicEntry
    let sessions: [SessionListEntry]
    let named: Bool

    @ScaledMetric(relativeTo: .headline) private var logo = CoveTheme.Size.icon
    @ScaledMetric(relativeTo: .body) private var disc = CoveTheme.Size.send

    /// As many agents as fit beside each other on the narrowest phone.
    private static let agents = 8

    var body: some View {
        let state = TopicRules.state(of: topic, in: sessions)
        let mark = TopicMark(lead: state.lead, waiting: state.waiting)
        let working = agents
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(spacing: CoveTheme.Space.s1) {
                if named, let domain = coordinator.appStore.domain(id: topic.id.domainID) {
                    DomainMark(coordinator: coordinator, domain: domain, size: logo)
                }
                Text(verbatim: topic.name)
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(topic.isOver ? CoveTheme.Colors.text2 : CoveTheme.Colors.text)
                    .lineLimit(2)
                Spacer(minLength: CoveTheme.Space.s1)
                mark
            }
            if !working.isEmpty {
                HStack(spacing: CoveTheme.Space.s1) {
                    ForEach(working.prefix(Self.agents)) { entry in
                        AgentMarkView(agentID: entry.agent, state: entry.dotState)
                            .frame(
                                width: entry.scopedID == topic.main ? disc : nil,
                                height: disc
                            )
                            .background { if entry.scopedID == topic.main { Circle().fill(CoveTheme.Colors.fill2) } }
                    }
                    if working.count > Self.agents {
                        Text(verbatim: "+\(working.count - Self.agents)")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }
            if let calling {
                Text(verbatim: calling.displayTitle)
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(calling.dotState == .error ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
                    .lineLimit(1)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: topic.name))
        .accessibilityValue(
            Text(verbatim: [mark.spoken, calling?.displayTitle ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")))
    }

    /// Its open conversations: the main one, then in the order they were opened.
    private var agents: [SessionListEntry] {
        let open = sessions.filter { $0.archivedAt == nil && $0.hasChat }
            .sorted { SessionStatusRules.compareTimestamps($0.openedAt, $1.openedAt) < 0 }
        return open.filter { $0.scopedID == topic.main } + open.filter { $0.scopedID != topic.main }
    }

    private var calling: SessionListEntry? {
        sessions.filter { $0.dotState == .waiting || $0.dotState == .error }.leadSession
            .flatMap { $0.scopedID == topic.main ? nil : $0 }
    }
}

/// Nothing made yet: one button, and the open conversations that sent work out, each a topic already but for its name.
private struct NoTopicsYet: View {
    let coordinator: AppCoordinator
    let start: () -> Void
    let make: (ScopedSessionID) -> Void

    private static let offered = 5

    var body: some View {
        let domains = coordinator.appStore.shownDomains.filter { $0.hasModule(.topics) }
        let candidates = TopicRules.candidates(
            in: domains.flatMap(\.sessionListEntries), topics: [], limit: Self.offered)
        Section {
            VStack(spacing: CoveTheme.Space.s1Half) {
                Text("No topics yet")
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)
                Button(action: start) {
                    Text("New Topic")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.onAccent)
                        .padding(.horizontal, CoveTheme.Space.s2)
                        .frame(minHeight: CoveTheme.Size.button)
                        .background(CoveTheme.Colors.accent, in: Capsule())
                }
                .buttonStyle(.covePill)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, CoveTheme.Space.s4)
            .listRowBackground(Color.clear)
        }
        if !candidates.isEmpty {
            Section("Make a Topic") {
                ForEach(candidates, id: \.entry.id) { candidate in
                    Button {
                        make(candidate.entry.scopedID)
                    } label: {
                        HStack(spacing: CoveTheme.Space.s1) {
                            AgentMarkView(agentID: candidate.entry.agent, state: candidate.entry.dotState)
                            Text(verbatim: candidate.entry.displayTitle)
                                .foregroundStyle(CoveTheme.Colors.text)
                                .lineLimit(1)
                            Spacer(minLength: CoveTheme.Space.s1)
                            Text("Sent out \(candidate.sent)")
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .buttonStyle(.coveLabelRow)
                }
            }
        }
    }
}

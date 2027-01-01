import CoveKit
import SwiftUI

/// The topics of the shown domains (design/topics.md §8).
struct TopicsView: View {
    let coordinator: AppCoordinator
    let wide: Bool
    let selected: ScopedTopicID?
    let routes: TopicRoutes
    let onOpenModule: (HomeModuleDestination) -> Void
    let onOpenSession: (ScopedSessionID) -> Void

    var body: some View {
        let store = coordinator.appStore
        TopicListView(
            coordinator: coordinator, wide: wide, selected: selected, routes: routes,
            topics: store.topicList(layout: coordinator.navigationLayout), cards: TopicCards(store: store)
        )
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
}

private struct TopicListView: View {
    let coordinator: AppCoordinator
    let wide: Bool
    let selected: ScopedTopicID?
    let routes: TopicRoutes
    let topics: TopicList
    let cards: TopicCards

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsOver = false
    @State private var asked: TopicActions.Ask?
    @State private var reorder = ListReorder()
    @State private var viewport = TopicViewport()

    private var ids: [String] { topics.live.map(\.id.storageKey) }

    var body: some View {
        ScrollViewReader { proxy in
            List {
                if topics.live.isEmpty && topics.ended.isEmpty {
                    NoTopicsYet(coordinator: coordinator, start: routes.start, make: routes.make)
                }
                ForEach(reorder.arranged(topics.live).enumerated(), id: \.element.id.storageKey) { index, topic in
                    Section { liveCard(topic, at: index) }.id(topic.id.storageKey)
                }
                if !topics.ended.isEmpty { ended }
            }
            .listStyle(.insetGrouped)
            .listSectionSpacing(CoveTheme.Space.s1)
            .onScrollGeometryChange(for: ScrollGeometry.self) {
                $0
            } action: { previous, geometry in
                viewport.top = geometry.contentInsets.top
                viewport.bottom = geometry.containerSize.height - geometry.contentInsets.bottom
                reorder.scrollOffset = geometry.contentOffset.y
                // A stationary finger still crosses slots as the last edge scroll settles.
                if previous.contentOffset.y != geometry.contentOffset.y, let finger = reorder.finger {
                    reorder.move(to: finger, reduced: true)
                }
            }
            .scrollDisabled(reorder.lift != nil)
            .coordinateSpace(.named(ListReorder.space))
            .overlay(alignment: .topLeading) { liftedCard }
            .sensoryFeedback(.impact(weight: .light), trigger: reorder.lifts)
            .onChange(of: reorder.finger) {
                reorder.edgeScroll(
                    ids: ids, proxy: proxy, reduced: reduceMotion,
                    top: viewport.top, bottom: viewport.bottom)
            }
            .onChange(of: ids) { finish(false) }
            .onDisappear { finish(false) }
            .modifier(TopicActions(coordinator: coordinator, asked: $asked))
        }
    }

    private func row(_ topic: TopicEntry, at index: Int? = nil) -> some View {
        TopicCardRow(
            coordinator: coordinator, topic: topic, cards: cards, wide: wide, selected: wide && selected == topic.id,
            routes: routes, asked: $asked, drag: drag(topic, at: index))
    }

    private func liveCard(_ topic: TopicEntry, at index: Int) -> some View {
        let id = topic.id.storageKey
        let lifted = reorder.lift?.place.id == id
        return row(topic, at: index)
            .disabled(reorder.lift != nil)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(ListReorder.space))
            } action: {
                reorder.frames[id] = $0
            }
            .onGeometryChange(for: CGFloat?.self) {
                if #available(iOS 27.0, *) { return $0.concentricCornerRadii?.topLeading }
                return nil
            } action: {
                if let radius = $0, radius > 0 { viewport.radius = radius }
            }
            .opacity(lifted ? 0 : 1)
            .listRowInsets(EdgeInsets())
            .listRowBackground(lifted ? Color.clear : Color(.secondarySystemGroupedBackground))
            .accessibilityActions {
                if index > 0 { Button("Move Up") { step(index, to: index - 1) } }
                if index + 1 < topics.live.count { Button("Move Down") { step(index, to: index + 1) } }
            }
    }

    @ViewBuilder private var ended: some View {
        Section {
            Button {
                showsOver.toggle()
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Text("Ended")
                    Text(verbatim: "\(topics.ended.count)").foregroundStyle(CoveTheme.Colors.text3).monospacedDigit()
                    ListChevron(open: showsOver)
                }
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.covePlainRow)
            .accessibilityValue(showsOver ? String(localized: "Expanded") : String(localized: "Collapsed"))
            .listRowBackground(Color.clear)
        }
        if showsOver {
            ForEach(topics.ended) { topic in Section { row(topic) } }
        }
    }

    private func drag(_ topic: TopicEntry, at from: Int?) -> LiftDragGesture {
        LiftDragGesture(
            enabled: from != nil && topics.live.count > 1, minimumDuration: CoveTheme.Delay.lift,
            sourceTop: { reorder.frames[topic.id.storageKey]?.minY ?? 0 },
            onBegan: { y in
                guard let from, reorder.lift == nil else { return }
                let keys = ids
                reorder.begin(
                    topics.place(at: from), from: from, spans: keys.map { [$0] }, spacing: CoveTheme.Space.s1,
                    y: y)
            },
            onChanged: { reorder.move(to: $0, reduced: reduceMotion) },
            onEnded: { finish(true) }, onCancelled: { finish(false) })
    }

    @ViewBuilder private var liftedCard: some View {
        if let lift = reorder.lift, topics.live.indices.contains(lift.from), let frame = reorder.frames[lift.place.id] {
            TopicCard(coordinator: coordinator, topic: topics.live[lift.from], cards: cards)
                .frame(width: frame.width, height: frame.height)
                .background(CoveTheme.Colors.surface, in: RoundedRectangle(cornerRadius: viewport.radius))
                .shadow(
                    color: CoveTheme.Colors.popShadow, radius: CoveTheme.Size.popShadow, y: CoveTheme.Size.popShadowY
                )
                // List reports frames under the navigation bar. Its overlay starts below the bar.
                .offset(x: frame.minX, y: lift.top - viewport.top)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private func finish(_ commit: Bool) {
        guard let lift = reorder.lift else { return }
        // The actual sections have already taken their destination slots. Reveal the row there
        // in the same transaction as the preference change, with no second List move.
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            if let move = reorder.end(
                commit: commit && lift.place.visible == ids, layout: coordinator.navigationLayout, reduced: true)
            {
                save(move.layout, from: lift.from, to: move.slot)
            }
        }
    }

    private func step(_ index: Int, to slot: Int) {
        guard let layout = coordinator.navigationLayout.moving(topics.place(at: index), to: slot) else { return }
        // motion: Reordering the session list (iPhone, iPad)
        withAnimation(reduceMotion ? nil : .easeOut(duration: CoveTheme.Motion.fast)) {
            save(layout, from: index, to: slot)
        }
    }

    private func save(_ layout: NavigationLayout, from index: Int, to slot: Int) {
        coordinator.setNavigationLayout(layout)
        let name = topics.live[index].name
        AccessibilityNotification.Announcement(String(localized: "\(name), \(slot + 1) of \(topics.live.count)")).post()
    }
}

/// Scroll measurements are input to the next gesture event and need no redraw of their own.
@MainActor private final class TopicViewport {
    var top: CGFloat = 0
    var bottom: CGFloat?
    var radius = CoveTheme.Radius.group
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

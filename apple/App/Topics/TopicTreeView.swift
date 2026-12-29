import CoveKit
import SwiftUI

/// Who sent out whom in a topic (design/topics.md §2), in the order the sessions were opened. A page of a narrow
/// window; in a wide one it comes down from the session's top right. Tapping a session opens it.
struct TopicTreeView: View {
    let coordinator: AppCoordinator
    let topicID: ScopedTopicID
    /// The session it was opened from.
    let current: ScopedSessionID?
    let routes: TopicRoutes
    let onDissolved: () -> Void

    @State private var folded = Set<ScopedSessionID>()
    @State private var showsClosed = false
    @State private var asked: TopicActions.Ask?

    var body: some View {
        let topic = coordinator.appStore.topic(topicID)
        let sessions = coordinator.appStore.domain(id: topicID.domainID)?.sessionListEntries ?? []
        let found = topic.map { TopicRules.tree(of: $0, in: sessions) } ?? (tree: [], closed: [])
        List {
            if let topic {
                ForEach(rows(found.tree)) { row in
                    TopicTreeRow(row: row, current: row.node.id == current) {
                        routes.openSession(row.node.id, topic)
                    } toggle: {
                        fold(row.node.id)
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if row.node.open {
                            HomeSwipeAction.closeSession.button {
                                Task { await coordinator.closeSession(row.node.id) }
                            }
                        }
                    }
                }
                if !found.closed.isEmpty { closed(found.closed, in: topic) }
            }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, CoveTheme.Size.row)
        .navigationTitle(topic?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let topic {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        TopicMenuItems(topic: topic, asked: $asked, routes: routes)
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .accessibilityLabel("More")
                    .accessibilityIdentifier("topic-menu")
                }
            }
        }
        .modifier(TopicActions(coordinator: coordinator, asked: $asked))
        .onChange(of: topic == nil) { _, gone in
            // Dissolved, here or on another client.
            if gone { onDissolved() }
        }
        .background(CoveTheme.Colors.win)
    }

    private func fold(_ id: ScopedSessionID) {
        if folded.remove(id) == nil { folded.insert(id) }
    }

    /// The rows shown, each with the lines that come down past it.
    private func rows(_ nodes: [TopicNode], depth: Int = 0, above: [Bool] = []) -> [TopicTreeRow.Row] {
        nodes.enumerated().flatMap { index, node -> [TopicTreeRow.Row] in
            let last = index == nodes.count - 1
            // The main session's are the topic: they do not fold.
            let open = node.main || !folded.contains(node.id)
            let row = TopicTreeRow.Row(
                node: node, depth: depth, above: above, last: last, sent: node.everyEntry.count - 1, unfolded: open)
            let below = depth == 0 ? [] : above + [!last]
            return [row] + (open ? self.rows(node.kids, depth: depth + 1, above: below) : [])
        }
    }

    @ViewBuilder private func closed(_ entries: [SessionListEntry], in topic: TopicEntry) -> some View {
        Button {
            showsClosed.toggle()
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Text("Closed")
                Text(verbatim: "\(entries.count)").foregroundStyle(CoveTheme.Colors.text3).monospacedDigit()
                ListChevron(open: showsClosed)
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
        }
        .listRowSeparator(.hidden)
        .accessibilityValue(showsClosed ? String(localized: "Expanded") : String(localized: "Collapsed"))
        if showsClosed {
            ForEach(entries) { entry in
                TopicTreeRow(
                    row: .init(
                        node: TopicNode(entry: entry, open: false, main: false, kids: []), depth: 0, above: [],
                        last: true, sent: 0, unfolded: true),
                    current: entry.scopedID == current
                ) {
                    routes.openSession(entry.scopedID, topic)
                } toggle: {
                }
            }
        }
    }
}

/// A session of the tree: the agent's mark and the title with its state, and under it where it works. A closed one is
/// faded and has one line.
struct TopicTreeRow: View {
    struct Row: Identifiable {
        let node: TopicNode
        let depth: Int
        /// For each session it is under but the outermost, whether that one has another next to it further down: its
        /// line comes past this row.
        let above: [Bool]
        let last: Bool
        /// How many it sent out, all the way down.
        let sent: Int
        let unfolded: Bool

        var id: ScopedSessionID { node.id }
    }

    let row: Row
    let current: Bool
    let open: () -> Void
    let toggle: () -> Void

    @ScaledMetric(relativeTo: .body) private var mark = CoveTheme.Size.mark

    private var entry: SessionListEntry { row.node.entry }
    private var step: CGFloat { mark + CoveTheme.Space.s1 }
    private var place: String {
        [entry.deviceName, entry.repoName, entry.branch].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var call: SessionDotState? {
        row.node.kids.flatMap(\.everyEntry).filter { $0.dotState == .waiting || $0.dotState == .error }
            .leadSession?.dotState
    }

    var body: some View {
        // As in the session list, the number is a button of its own: the row's lies under the words.
        HStack(alignment: .top, spacing: CoveTheme.Space.s1) {
            AgentMarkView(
                agentID: entry.agent, state: row.node.open ? entry.dotState : SessionDotState.none, size: mark
            )
            .allowsHitTesting(false)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: CoveTheme.Space.s1) {
                    SessionRowLabel(
                        title: entry.displayTitle, color: titleColor, font: CoveTheme.Typography.body, fills: false
                    )
                    .allowsHitTesting(false)
                    if row.sent > 0, !row.node.main {
                        SentOutButton(
                            sent: .init(
                                count: row.sent, open: row.unfolded, call: row.unfolded ? nil : call, toggle: toggle)
                        )
                        // As high as its line: a taller one would push the second line away.
                        .frame(maxHeight: mark)
                    }
                    Spacer(minLength: 0)
                    if row.node.open { RowStatusMark(state: entry.dotState) }
                }
                if row.node.open {
                    Text(verbatim: place)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .allowsHitTesting(false)
                }
            }
        }
        .padding(.vertical, CoveTheme.Space.s1Half)
        .padding(.leading, CGFloat(row.depth) * step)
        .background { TreeLines(row: row, mark: mark, step: step, top: CoveTheme.Space.s1Half) }
        .background {
            Button(action: open) {
                RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                    .fill(current ? CoveTheme.Colors.sel : .clear)
                    .padding(.horizontal, -CoveTheme.Space.s1)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.coveListRow)
        }
        .listRowInsets(EdgeInsets(top: 0, leading: CoveTheme.Space.s2, bottom: 0, trailing: CoveTheme.Space.s2))
        .listRowSeparator(.hidden)
        .listRowBackground(CoveTheme.Colors.win)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: spoken))
        .accessibilityAddTraits(current ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, open)
        .accessibilityActions {
            if row.sent > 0, !row.node.main { Button("Sent out \(row.sent)", action: toggle) }
        }
        .accessibilityIdentifier("topic-session")
    }

    private var titleColor: Color {
        guard row.node.open else { return CoveTheme.Colors.text3 }
        return entry.dotState == .none || entry.dotState == .offline ? CoveTheme.Colors.text2 : CoveTheme.Colors.text
    }

    private var spoken: String {
        let state =
            row.node.open
            ? CoveCopy.stateLabel(entry.dotState, deviceOffline: entry.deviceOffline) : String(localized: "Closed")
        return [entry.spokenLabel(state: state), row.node.open ? place : ""].filter { !$0.isEmpty }
            .joined(separator: ", ")
    }
}

/// The thin lines from a session to the ones it sent out: down from its mark, and across to each of theirs.
private struct TreeLines: View {
    let row: TopicTreeRow.Row
    let mark: CGFloat
    let step: CGFloat
    /// From the row's top to its mark's.
    let top: CGFloat

    var body: some View {
        Canvas { context, size in
            let middle = top + mark / 2
            var path = Path()
            func x(_ level: Int) -> CGFloat { CGFloat(level) * step + mark / 2 }
            for (level, goesOn) in row.above.enumerated() where goesOn {
                path.move(to: CGPoint(x: x(level), y: 0))
                path.addLine(to: CGPoint(x: x(level), y: size.height))
            }
            if row.depth > 0 {
                let at = x(row.depth - 1)
                let bend = CoveTheme.Radius.item
                path.move(to: CGPoint(x: at, y: 0))
                path.addLine(to: CGPoint(x: at, y: middle - bend))
                path.addQuadCurve(
                    to: CGPoint(x: at + bend, y: middle), control: CGPoint(x: at, y: middle))
                path.addLine(to: CGPoint(x: x(row.depth) - mark / 2 - CoveTheme.Space.tight, y: middle))
                if !row.last {
                    path.move(to: CGPoint(x: at, y: middle - bend))
                    path.addLine(to: CGPoint(x: at, y: size.height))
                }
            }
            if row.unfolded, !row.node.kids.isEmpty {
                path.move(to: CGPoint(x: x(row.depth), y: top + mark + CoveTheme.Space.tight))
                path.addLine(to: CGPoint(x: x(row.depth), y: size.height))
            }
            context.stroke(path, with: .color(CoveTheme.Colors.hair), lineWidth: CoveTheme.Size.stroke)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The way from a session to its topic's tree, at the top right of its page: a dot while another session of the topic
/// waits for the user or failed.
struct TopicTreeButton: View {
    let coordinator: AppCoordinator
    let topic: TopicEntry
    let session: ScopedSessionID
    let wide: Bool
    let routes: TopicRoutes

    @State private var shows = false

    private var call: SessionDotState? {
        coordinator.appStore.domain(id: topic.id.domainID)?.sessionListEntries
            .filter { $0.topic == topic.id && $0.scopedID != session && $0.archivedAt == nil }
            .filter { $0.dotState == .waiting || $0.dotState == .error }.leadSession?.dotState
    }

    var body: some View {
        let call = self.call
        Button {
            if wide { shows = true } else { routes.openTree(topic) }
        } label: {
            Image(systemName: "list.bullet.indent")
                .coveIconFrame(CoveTheme.Size.chip)
                .overlay(alignment: .topTrailing) {
                    if let call {
                        StatusDotView(state: call, size: CoveTheme.Size.dot).padding(CoveTheme.Space.tight)
                    }
                }
        }
        .buttonStyle(.coveCircle)
        .glassEffect(.regular, in: Circle())
        .accessibilityLabel("Sessions in the topic")
        .accessibilityValue(call.map { CoveCopy.stateLabel($0, deviceOffline: false) } ?? "")
        .accessibilityIdentifier("topic-tree")
        .popover(isPresented: $shows) {
            NavigationStack {
                TopicTreeView(
                    coordinator: coordinator, topicID: topic.id, current: session,
                    routes: TopicRoutes(
                        open: routes.open,
                        openSession: { id, topic in
                            shows = false
                            routes.openSession(id, topic)
                        },
                        openTree: routes.openTree,
                        replaceMain: { topic in
                            shows = false
                            routes.replaceMain(topic)
                        }, start: routes.start, make: routes.make),
                    onDissolved: { shows = false })
            }
            .frame(minWidth: CoveTheme.Size.topicTree, minHeight: CoveTheme.Size.topicTree)
        }
    }
}

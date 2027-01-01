import CoveKit
import SwiftUI

struct EventRoutes {
    let conversation: @MainActor (ScopedSessionID) -> AnyView
    let jump: @MainActor (ScopedSessionID) -> Void
}

extension EnvironmentValues {
    @Entry var eventRoutes: EventRoutes? = nil
}

/// An event's card (design/inbox.md §6). The inbox and a message that was given the event present it in a sheet, the
/// plugin's history pushes it.
struct EventCardView: View {
    let coordinator: AppCoordinator
    let fallback: String
    var onJump: ((ScopedSessionID) -> Void)?
    @State private var model: PluginEventCard
    @State private var opened: ScopedSessionID?
    /// The list of what there is that is pushed.
    @State private var listing: EventDestination.Kind?
    @FocusState private var writing: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.eventRoutes) private var routes

    /// `entry`: what waits in the inbox with it.
    init(
        coordinator: AppCoordinator, domain: DomainModel, plugin: String, id: String, entry: String?, fallback: String,
        onJump: ((ScopedSessionID) -> Void)? = nil
    ) {
        self.coordinator = coordinator
        self.fallback = fallback
        self.onJump = onJump
        _model = State(
            initialValue: PluginEventCard(
                coordinator: coordinator, domain: domain, plugin: plugin, id: id, entry: entry))
    }

    private var plugin: Plugin? { model.content?.info.plugin ?? model.domain.plugins.items[model.plugin] }
    private var reachable: Bool { model.domain.isReachable }

    var body: some View {
        PluginCardContents(
            domainID: model.domain.id, icon: plugin?.icon, coordinator: coordinator, plugin: plugin?.name ?? "",
            account: model.content?.event.account?.name ?? (plugin?.accounts == nil ? plugin?.account?.name : nil),
            title: model.content?.event.title ?? fallback, opened: $opened,
            conversation: { routes?.conversation($0) ?? AnyView(EmptyView()) }, jump: jump
        ) {
            if let content = model.content {
                EventBody(event: content.event)
                if content.earlier > 0, let pages = model.earlier() {
                    EarlierEvents(count: content.earlier, reachable: reachable, pages: pages)
                }
            } else if model.gone {
                Text("This event is no longer available")
            } else {
                CardUnread(failure: model.unread, again: reachable ? { Task { await model.retry() } } : nil)
            }
        } footer: {
            if let session = model.session {
                EventRecipient(model: model, open: { opened = session }, jump: { jump(session) })
            }
            // Keeps its room while the card is read, so nothing moves when it comes.
            EventAnswer(
                coordinator: coordinator, model: model, focused: $writing, listing: $listing, opened: $opened,
                leave: { dismiss() }
            )
            .disabled(model.content == nil).opacity(model.content == nil ? 0 : 1)
            .accessibilityHidden(model.content == nil)
        }
        .navigationDestination(item: $listing) { kind in
            DestinationPage(coordinator: coordinator, domain: model.domain, kind: kind, destination: $model.destination)
                // Back in the box, and only once the page is gone: sooner, the keyboard comes up over the box.
                .onDisappear { writing = true }
        }
        // Left in the box, the system would put the keyboard back by itself while the page still leaves.
        .onChange(of: listing) { _, kind in if kind != nil { writing = false } }
        // Read again once the hub is back; what was read stays.
        .task(id: reachable) { await model.read() }
    }

    private func jump(_ id: ScopedSessionID) {
        if let onJump {
            onJump(id)
        } else {
            dismiss()
            routes?.jump(id)
        }
    }
}

/// The session it went to.
private struct EventRecipient: View {
    let model: PluginEventCard
    let open: () -> Void
    let jump: () -> Void
    @State private var found: EventDestination.Choice?

    var body: some View {
        CardSession(title: found?.title ?? "", agent: found?.agent, open: open, jump: jump)
            .task(id: model.session) { found = await model.recipient() }
    }
}

/// Later or Done, and once something is written where it goes.
private struct EventAnswer: View {
    let coordinator: AppCoordinator
    @Bindable var model: PluginEventCard
    var focused: FocusState<Bool>.Binding
    @Binding var listing: EventDestination.Kind?
    @Binding var opened: ScopedSessionID?
    let leave: () -> Void
    @State private var environment = false

    private var new: Bool { model.destination.mode == .newSession || model.destination.mode == .newTopic }

    var body: some View {
        let draft = model.draft
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if let since = draft.sending, new {
                WorkingStatusRow(detail: String(localized: "Creating session"), sinceISO: since.ISO8601Format())
            }
            if model.answering { target }
            if let failure = draft.failure {
                CardFailure(
                    sentence: draft.unanswered
                        ? String(localized: "Couldn't confirm it was handed over")
                        : failure.sentence(String(localized: "Couldn't hand it over")), details: failure.details)
            }
            CardInput(
                // design-lint: allow H13 the box of a card in the inbox (states.md §4)
                label: "Ask an agent", text: Binding(get: { model.text }, set: { model.write($0) }), focus: focused)
            HStack {
                if model.answering {
                    CardButton(title: Text("Send"), main: CoveTheme.Colors.accent, ready: model.target != nil) {
                        // Out of the box only once it is handed over: sooner, what it suggests were gone before it is
                        // sent, and left in it, the keyboard were back with the card.
                        Task {
                            let given = await model.send()
                            focused.wrappedValue = given == nil
                            if let given { opened = given }
                        }
                    }
                } else if let row = model.entry {
                    if row.place == .later {
                        CardButton(title: Text("Back")) { mark(.open) }
                    } else {
                        CardButton(title: Text("Later")) { mark(.later) }
                    }
                    CardButton(title: Text("Done")) { mark(.done) }
                }
            }
            .controlSize(.large)
        }
        .disabled(draft.sending != nil)
        .task(id: draft.box.modelTarget) { await draft.box.loadModelMenu() }
        .onChange(of: focused.wrappedValue) { _, on in
            if on {
                model.begin()
                if model.suggested { selectAll() }
            } else if listing == nil, !environment {
                model.end()
            }
        }
        // Like the list, the environment is part of the area: the keyboard is back in the box after it.
        .sheet(isPresented: $environment) {
            focused.wrappedValue = true
        } content: {
            EnvironmentSheet(model: draft.box, chooseAgent: true) { environment = false }
        }
    }

    private var target: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: CoveTheme.Space.s2) { chips }
            VStack(alignment: .leading, spacing: 0) { chips }
        }
        .buttonStyle(.cove)
        .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
    }

    @ViewBuilder private var chips: some View {
        EventDestinationPicker(
            destination: $model.destination, offers: model.content?.offers ?? .init(),
            topics: model.domain.hasModule(.topics), listing: $listing)
        if new {
            Button {
                environment = true
            } label: {
                let box = model.draft.box
                let label = [box.agent?.name, box.label?.device, box.usesTopicHome ? nil : box.label?.project]
                    .compactMap(\.self)
                    .joined(separator: " · ")
                HStack(spacing: CoveTheme.Space.tight) {
                    Text(verbatim: label.isEmpty ? String(localized: "Choose Environment") : label).lineLimit(1)
                    Image(systemName: "chevron.down")
                }
                .frame(minHeight: CoveTheme.Size.hit)
            }
        }
    }

    /// The suggestion is replaced by what is typed, and used by sending it.
    private func selectAll() {
        Task {
            UIApplication.shared.sendAction(
                #selector(UIResponderStandardEditActions.selectAll(_:)), to: nil, from: nil, for: nil)
        }
    }

    private func mark(_ target: InboxMove.Target) {
        model.mark(target)
        leave()
    }
}

/// The events that wait with a card's from before it: behind their number, the newest first, a page at a time.
private struct EarlierEvents: View {
    let count: Int
    let reachable: Bool
    @State var pages: EventPages
    @State private var open = false
    @State private var unfolded: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FoldingRow(open: open) {
                Text("\(count) earlier").foregroundStyle(CoveTheme.Colors.text2)
                Spacer(minLength: 0)
            } toggle: {
                open.toggle()
                if open, !pages.loaded { Task { await pages.open() } }
            }
            if open {
                if pages.loaded {
                    // A shorter last page keeps the room of a full one, so the arrows stay where they were pressed.
                    VStack(alignment: .leading, spacing: 0) { ForEach(pages.items, id: \.id, content: row) }
                        .frame(
                            minHeight: count > EventPages.size
                                ? CGFloat(EventPages.size) * CoveTheme.Size.row : nil, alignment: .top)
                    if count > EventPages.size { pager }
                } else {
                    CardUnread(failure: pages.failure, again: reachable ? { Task { await pages.open() } } : nil)
                }
            }
        }
        .font(CoveTheme.Typography.body)
    }

    @ViewBuilder private func row(_ event: PluginEvent) -> some View {
        let shown = unfolded.contains(event.id)
        FoldingRow(open: shown) {
            Text(verbatim: event.title).lineLimit(shown ? nil : 1).frame(maxWidth: .infinity, alignment: .leading)
            EventTime(event: event)
        } toggle: {
            if unfolded.remove(event.id) == nil { unfolded.insert(event.id) }
        }
        if shown {
            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) { EventBody(event: event) }
                .padding(.bottom, CoveTheme.Space.s2)
        }
    }

    private var pager: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let failure = pages.failure {
                CardFailure(
                    sentence: failure.sentence(String(localized: "Couldn't load the details")), details: failure.details
                )
            }
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                Text(verbatim: "\(pages.offset + 1)–\(pages.offset + pages.items.count) / \(count)").monospacedDigit()
                    .padding(.trailing, CoveTheme.Space.s1)
                turn("chevron.left", "Previous Page", pages.hasPrevious) { await pages.back() }
                turn("chevron.right", "Next Page", pages.hasNext) { await pages.forward() }
            }
            .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
        }
    }

    private func turn(
        _ symbol: String, _ label: LocalizedStringKey, _ there: Bool, _ go: @escaping () async -> Void
    ) -> some View {
        Button {
            Task { await go() }
        } label: {
            Image(systemName: symbol).coveIconFrame(CoveTheme.Size.hit)
        }
        .buttonStyle(.cove).foregroundStyle(CoveTheme.Colors.text2).disabled(!there)
        .opacity(there ? 1 : CoveTheme.Opacity.disabled)
        .accessibilityLabel(label)
    }
}

/// A row that unfolds what is under it.
private struct FoldingRow<Label: View>: View {
    let open: Bool
    @ViewBuilder let label: () -> Label
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: CoveTheme.Space.s1) {
                label()
                ListChevron(open: open)
            }
            .frame(minHeight: CoveTheme.Size.row)
            .contentShape(Rectangle())
        }
        .buttonStyle(.cove)
        .accessibilityValue(Text(open ? String(localized: "Expanded") : String(localized: "Collapsed")))
    }
}

struct EventTime: View {
    let event: PluginEvent
    var body: some View {
        TimelineView(.everyMinute) { context in
            Text(verbatim: CoveCopy.shortTime(iso: event.at.rawValue, now: context.date))
        }
        .font(CoveTheme.Typography.footnote).monospacedDigit().foregroundStyle(CoveTheme.Colors.text3)
        .fixedSize()
    }
}

private struct EventBody: View {
    let event: PluginEvent
    var body: some View {
        let test = event.test == true ? String(localized: "Test") : nil
        let at = TimeFormatter.parseISO8601(event.at.rawValue)?.formatted(date: .abbreviated, time: .shortened)
        Text(verbatim: [test, event.actor?.name, event.source?.name, at].compactMap(\.self).joined(separator: " · "))
            .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
        if let blocks = event.blocks, !blocks.isEmpty {
            PluginBlocks(blocks: blocks, selections: .constant([:]))
        } else if let text = event.body ?? event.summary {
            ChatMarkdownView(markdown: text)
        }
        if let link = event.link, let url = URL(string: link.url) {
            Link(destination: url) { Text(verbatim: link.label) }
        }
    }
}

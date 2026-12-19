import CoveKit
import SwiftUI

#if DEBUG
    struct BackgroundConversation: View {
        @Bindable var model: BackgroundModel

        var body: some View {
            NavigationStack {
                BackgroundThread(agent: nil, onOpenSession: { _ in model.path = [] })
                    .navigationTitle(model.work.snapshot.title)
            }
            .environment(model)
            .tint(CoveTheme.Colors.text)
        }
    }
#endif

/// Each page owns its presentation, but the path and the requests belong to the main session.
extension View {
    func backgroundRoutes(
        _ model: BackgroundModel, parent: String?, onOpenSession: @escaping (String) -> Void
    ) -> some View {
        navigationDestination(item: model.child(of: parent)) { id in
            BackgroundThread(agent: id, onOpenSession: onOpenSession)
                .environment(model)
        }
        .sheet(
            isPresented: Binding(
                get: { model.panel && model.path.last == parent },
                set: { if !$0 { model.panel = false } }
            ), onDismiss: model.didDismiss
        ) {
            BackgroundSheet().environment(model)
        }
    }
}

private struct BackgroundThread: View {
    @Environment(BackgroundModel.self) private var model
    let agent: String?
    let onOpenSession: (String) -> Void
    @State private var expandedTurns = Set<String>()
    @State private var expandedSteps = Set<String>()
    @State private var expandedTOCs = Set<String>()
    @State private var readingPlan: PendingInteractionCard?
    @State private var reader: SessionReaderDestination?
    @State private var attachment: TimelineAttachment?
    @State private var pageHeights: SessionPageHeights?
    @State private var position = ScrollPosition(idType: String.self)
    @State private var followsLatest = true
    @State private var pageWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var chatLine = CoveTheme.Chat.lineHeight
    @ScaledMetric(relativeTo: .subheadline) private var trailingControlWidth = NavigationTitleWidth.textButtonBase

    private var entry: BackgroundEntry? { agent.flatMap { model.work[$0] } }
    private var canCompose: Bool { model.interactive && (agent.map(model.work.canCompose) ?? true) }
    private var card: PendingInteractionCard? {
        model.card(for: agent)
    }

    var body: some View {
        let turns = model.work.turns(for: agent)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: CoveTheme.Size.turnGap) {
                if let session = model.session, session.hasMoreBefore {
                    if session.isLoadingHistory {
                        LoadingBarsView()
                    } else {
                        Button(session.historyFailed ? "Retry" : "Load more") {
                            Task { await session.loadOlderHistory() }
                        }
                        .buttonStyle(.cove)
                        .frame(minHeight: CoveTheme.Size.hit)
                    }
                }
                ForEach(turns) { turn in
                    VStack(alignment: .leading, spacing: CoveTheme.Size.replyGap) {
                        if agent == nil, !turn.hasUserMessage, let wake = model.work.wake(for: turn.id) {
                            BackgroundWakeLine(wake: wake)
                        }
                        ChatTurnView(
                            turn: turn, isLive: turn.status == .running, onRewind: nil, onFork: nil,
                            expandedTurns: $expandedTurns, expandedSteps: $expandedSteps,
                            expandedPlanTOCs: $expandedTOCs,
                            onOpenReader: { reader = $0 }, onOpenAttachment: { attachment = $0 },
                            onOpenSession: onOpenSession,
                            onOpenTask: { _ in })
                    }
                    .id(turn.id)
                }
                if let agent {
                    ForEach(model.work.messages.filter { $0.agent == agent && $0.state != .queued }) { message in
                        UserBubbleView(
                            text: message.text, attachments: [], failure: message.failure,
                            canResend: message.canRetry && canCompose && model.work.canSend(agent),
                            onResend: { model.session?.retryAgentMessage(message.id) }, onOpenAttachment: { _ in })
                    }
                    BackgroundStopError(id: agent)
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1Half)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(followsLatest ? .bottom : nil, for: .sizeChanges)
        .defaultScrollAnchor(.top, for: .alignment)
        .onScrollPhaseChange { _, phase, context in
            if phase == .interacting { followsLatest = false }
            if phase == .idle {
                let geometry = context.geometry
                followsLatest = geometry.visibleRect.maxY >= geometry.contentSize.height - CoveTheme.Size.hairline
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .simultaneousGesture(TapGesture().onEnded { hideKeyboard() })
        .onAppear {
            if let agent, let saved = model.positions[agent] { position = saved }
        }
        .onDisappear {
            if let agent { model.positions[agent] = position }
        }
        .onChange(of: model.work.messages.count) { previous, count in
            // The size-change anchor already follows delivery and keyboard insets at the end.
            guard count > previous, let message = model.work.messages.last, message.agent == agent,
                !followsLatest
            else { return }
            followsLatest = true
            let target = message.state == .queued ? turns.last?.id : message.id
            if let target { position.scrollTo(id: target, anchor: .bottom) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if canCompose || card != nil {
                BackgroundDock(
                    agent: agent, card: readingPlan == nil ? card : nil, canCompose: canCompose,
                    onReadPlan: { readingPlan = $0 }
                )
                .environment(\.sessionPageHeights, pageHeights)
            }
        }
        .background(CoveTheme.Colors.win.ignoresSafeArea())
        .measurePageWidth($pageWidth)
        .measureSessionPage($pageHeights, chatLine: chatLine)
        .backgroundRoutes(model, parent: agent, onOpenSession: onOpenSession)
        .navigationDestination(item: $reader) { destination in
            SessionReaderView(
                destination: destination, pendingCard: card, isResponding: model.isResponding,
                answerFailure: model.answerFailure, onAnswer: model.respond, session: model.session)
        }
        .sheet(item: $attachment) { file in
            if let session = model.session { AttachmentPreviewSheet(model: session, attachment: file) }
        }
        .navigationDestination(item: $readingPlan) { plan in
            let current = card?.id == plan.id && card?.occurrence == plan.occurrence
            SessionReaderView(
                destination: .plan(title: plan.title, markdown: plan.planMarkdown ?? plan.prompt),
                pendingCard: current ? card : nil,
                isResponding: model.isResponding, answerFailure: model.answerFailure,
                onAnswer: model.respond, session: model.session
            )
            .onChange(of: current) { _, matches in
                if !matches { readingPlan = nil }
            }
        }
        .optionalNavigationTitle(entry?.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let entry {
                let showsStop = !canCompose && model.interactive && model.work.canStop(entry.id)
                let trailingWidth = trailingControlWidth + (showsStop ? CoveTheme.Size.hit + CoveTheme.Space.s1 : 0)
                ToolbarItem(placement: .title) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        BackgroundSymbol(group: .agent, dot: entry.dot)
                            .fixedSize()
                        Text(verbatim: entry.displayName)
                            .font(CoveTheme.Typography.headline)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if !canCompose {
                            Image(systemName: "lock").font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text3)
                                .fixedSize()
                                .accessibilityLabel("Read only").accessibilityIdentifier("background.readOnly")
                        }
                    }
                    .capped(.horizontal, at: NavigationTitleWidth.cap(pageWidth: pageWidth, trailing: trailingWidth))
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if showsStop { AgentStop(entry: entry) }
                    if model.work.isStopping(entry.id) {
                        Text("Stopping").font(CoveTheme.Typography.subheadline).foregroundStyle(CoveTheme.Colors.text2)
                    } else {
                        BackgroundDuration(entry: entry).font(CoveTheme.Typography.subheadline)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }
        }
    }

    private func hideKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}

private struct BackgroundDock: View {
    @Environment(BackgroundModel.self) private var model
    @Environment(\.sessionPageHeights) private var heights
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let agent: String?
    let card: PendingInteractionCard?
    let canCompose: Bool
    let onReadPlan: (PendingInteractionCard) -> Void
    @State private var selection: NSRange?
    @State private var composing = false
    @State private var focused = false
    @State private var editingCard = false
    @State private var expanded = false
    @State private var composerHeight = CoveTheme.Size.composerLine

    private var draft: Binding<String> {
        let id = agent ?? ""
        return Binding(get: { model.drafts[id] ?? "" }, set: { model.drafts[id] = $0 })
    }
    private var name: String { agent.flatMap { model.work[$0]?.displayName } ?? model.work.snapshot.title }
    private var hint: String {
        agent == nil ? String(localized: "Reply to \(name)") : String(localized: "Reply to “\(name)”")
    }
    private var enabled: Bool {
        !draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && (agent.map(model.work.canSend) ?? true)
    }

    var body: some View {
        let layout = heights?.layout(
            form: card?.kind == .form, composer: composerHeight, composing: focused, editing: editingCard,
            expanded: expanded)
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if let card {
                InteractionCardView(
                    card: card, isInReader: false, composerFocused: focused, layout: layout, agent: name,
                    toggleSummary: focused || expanded
                        ? {
                            // motion: Bottom area growing and shrinking
                            withAnimation(reduceMotion ? nil : .smooth(duration: CoveTheme.Motion.quick)) {
                                expanded.toggle()
                            }
                        } : nil,
                    editingChanged: { editingCard = $0 },
                    isSubmitting: model.isResponding || card.isResolving,
                    failure: model.answerFailure,
                    onAnswer: { model.respond(to: card, with: $0) },
                    onReadPlan: { onReadPlan(card) }
                )
                .id(card.occurrence)
                .accessibilityIdentifier("background.card")
            }
            if canCompose {
                if layout?.showsEntry == true {
                    Button(hint) { focused = true }
                        .buttonStyle(.cove)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                } else {
                    composer
                        .onGeometryChange(for: CGFloat.self) {
                            $0.size.height
                        } action: {
                            composerHeight = $0
                        }
                }
            }
        }
        .onChange(of: focused) { expanded = false }
        .padding(CoveTheme.Space.s1)
        .background(CoveTheme.Colors.win)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let agent {
                ForEach(model.work.messages.filter { $0.agent == agent && $0.state == .queued }) { message in
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "clock")
                        Text(verbatim: message.text).lineLimit(1)
                    }
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .font(CoveTheme.Typography.subheadline)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .accessibilityIdentifier("background.queued")
                }
            } else if model.work.count > 0 || model.work.snapshot.goal != nil {
                HStack(spacing: 0) {
                    if let goal = model.work.snapshot.goal {
                        HStack(spacing: CoveTheme.Space.s1) {
                            Image(systemName: "target")
                            Text("Goal").fixedSize()
                            Text(verbatim: goal).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.leading, CoveTheme.Space.s2)
                        .padding(.trailing, model.work.count > 0 ? 0 : CoveTheme.Space.s2)
                    }
                    BackgroundEntryButton()
                }
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
                .frame(minHeight: CoveTheme.Size.hit)
                Divider().padding(.horizontal, CoveTheme.Space.s2)
            }
            HStack(alignment: .bottom, spacing: CoveTheme.Space.tight) {
                SessionDraftField(
                    text: draft, selection: $selection, composing: $composing, focused: $focused,
                    placeholder: hint, maxLines: ComposerLines.max, completionCount: 0, submitSlash: false,
                    onKey: { _ in }
                )
                .overlay(alignment: .leading) {
                    if draft.wrappedValue.isEmpty {
                        Text(hint).font(CoveTheme.Typography.body)
                            .foregroundStyle(CoveTheme.Colors.text3).lineLimit(1).allowsHitTesting(false)
                    }
                }
                .padding(.leading, CoveTheme.Space.s2)
                .frame(minHeight: CoveTheme.Size.hit)
                .accessibilityIdentifier("background.draft")
                Button {
                    model.send(to: agent)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(CoveTheme.Typography.headline)
                        .coveIconFrame(CoveTheme.Size.send)
                        .foregroundStyle(enabled ? CoveTheme.Colors.win : CoveTheme.Colors.text3)
                        .background(enabled ? CoveTheme.Colors.text : CoveTheme.Colors.fill2, in: Circle())
                }
                .buttonStyle(.coveCircle).disabled(!enabled)
                .accessibilityLabel("Send").accessibilityIdentifier("background.send")
                if model.interactive, let agent, let entry = model.work[agent], model.work.canStop(agent) {
                    AgentStop(entry: entry)
                }
            }
            .padding(.trailing, CoveTheme.Space.tight)
            .padding(.vertical, CoveTheme.Space.tight)
        }
        .coveDock(cornerRadius: CoveTheme.Radius.composer, focused: focused)
    }
}

private struct AgentStop: View {
    @Environment(BackgroundModel.self) private var model
    let entry: BackgroundEntry

    var body: some View {
        Button {
            model.stop(entry.id)
        } label: {
            Image(systemName: "stop.fill")
                .font(CoveTheme.Typography.footnote)
                .coveIconFrame(CoveTheme.Size.send)
                .foregroundStyle(CoveTheme.Colors.win)
                .background(CoveTheme.Colors.text, in: Circle())
        }
        .buttonStyle(.coveCircle)
        .disabled(model.work.isStopping(entry.id))
        .accessibilityLabel("Stop “\(entry.displayName)”")
        .accessibilityIdentifier("background.stop.\(entry.id)")
    }
}

import CoveKit
import SwiftUI

/// Destinations pushed onto `SessionReaderView` from the conversation timeline or plan approval card.
enum SessionReaderDestination: Hashable, Identifiable {
    case plan(title: String, markdown: String)
    case tool(step: TimelineToolCall)

    var id: String {
        switch self {
        case .plan(let title, _): return "plan-\(title)"
        case .tool(let step): return "tool-\(step.id)"
        }
    }
}

/// The conversation (`design/components.md` §6): top-aligned, follows the end
/// while you are there, keeps still while you read; away from the end a round button brings you back.
struct ChatTimelineView: View {
    @Bindable var model: SessionDetailModel
    let onOpenReader: (SessionReaderDestination) -> Void
    let onOpenAttachment: (TimelineAttachment) -> Void
    let onOpenSession: (String) -> Void
    let onOpenTask: (String) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var expandedPlanTOCs: Set<String> = []
    @State var scroll = TimelineListScroll()
    @State var stepReveal = StepReveal()

    @ViewBuilder private func turnView(_ turn: TimelineTurn, dimmed: Bool) -> some View {
        if !turn.hasUserMessage, let wake = model.background.wake(for: turn.id) {
            BackgroundWakeLine(wake: wake)
                .padding(.bottom, CoveTheme.Size.replyGap)
        }
        ChatTurnView(
            turn: turn,
            isLive: !turn.isTerminal,
            betweenSteps: betweenSteps(in: turn),
            onRewind: rewindAction(turn.id),
            onFork: forkAction(turn.id),
            expandedTurns: $model.expandedTurns,
            expandedSteps: $model.expandedSteps,
            expandedPlanTOCs: $expandedPlanTOCs,
            onOpenReader: onOpenReader,
            onOpenAttachment: onOpenAttachment,
            onOpenSession: onOpenSession,
            onOpenTask: onOpenTask,
            switches: model.switchedMessages,
            listScroll: scroll,
            asyncReplyState: { model.asyncReplyState(for: $0) },
            isAsyncDismissed: { model.dismissedAsyncQuestions.contains($0) },
            onReplyAsync: !blocked && model.header.canComposePrompt ? { model.openAsyncReply($0) } : nil,
            onReopenAsync: !blocked && model.header.canComposePrompt ? { model.reopenAsyncQuestion($0) } : nil
        )
        .opacity(dimmed ? CoveTheme.Opacity.dimmed : 1)
        if let preview = model.activePreview, preview.anchorTurnID == turn.id {
            previewDivider(preview)
        }
    }

    @ViewBuilder private func switchFailures(after turn: String?) -> some View {
        ForEach(model.switchFailures[turn] ?? []) { row in
            ErrorCardView(sentence: row.failure.sentence, details: row.failure.details)
        }
    }

    private func sendingView(_ message: SendingMessageProjection) -> some View {
        UserBubbleView(
            text: message.text,
            attachments: message.attachments,
            failure: message.failure,
            canResend: model.canResend(message) && !blocked,
            onResend: { Task { await model.resendUnsent(id: message.id) } },
            onDelete: model.canDeleteUnsent(id: message.id) ? { model.deleteUnsent(id: message.id) } : nil,
            onOpenAttachment: onOpenAttachment
        )
    }

    @ViewBuilder private func timelineTail(for rows: TimelineRows) -> some View {
        // states.md §2: while the bottom area says the connection is gone, the running line goes.
        if !blocked, model.pendingCard == nil, !model.header.startupBlocked {
            if let since = model.resumingSince {
                WorkingStatusRow(detail: String(localized: "Resuming session"), sinceISO: since.ISO8601Format())
            } else if model.header.isWorking, !rows.endsWithFailure {
                let liveTurn = model.turns.last(where: { $0.id == liveTurnID })
                let inline = liveTurn?.hasInlineRunningWork == true
                // A group line that leads with its running step stays the only live line, interrupting or not.
                let groupLine = liveTurn?.endsInProcessGroup == true
                if model.header.isStarting || (model.isInterrupting && inline && !groupLine)
                    || (!inline && liveTurn.flatMap(betweenSteps(in:)) == nil)
                {
                    let activity = liveTurn?.activity
                    WorkingStatusRow(
                        detail: progressLabel(activity),
                        sinceISO: model.header.isStarting
                            ? model.header.workingSinceISO : activity?.since ?? model.header.workingSinceISO
                    )
                    .id("working-tail")
                }
            }
        }

        if let details = model.tailErrorDetails {
            ErrorCardView(
                sentence: SessionProjector.turnFailureSentence(
                    name: model.header.errorName ?? "", message: model.header.errorMessage ?? ""),
                details: details
            )
        }

        // An answer that failed is said on its card while the card is up.
        if let failure = model.failure, failure.action != .answer || model.pendingCard == nil {
            ErrorCardView(
                sentence: failure.sentence, details: failure.details,
                onRetry: model.canRetrySubscription ? { Task { await model.retrySubscription() } } : nil)
        }
    }

    private func timeline(_ rows: TimelineRows) -> some View {
        let dimmed = model.activePreview?.dimmedTurnIDs(in: model.turns) ?? []
        return List {
            Group {
                VStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: CoveTheme.Space.s1Half)
                    Group {
                        if model.isSubscribing && model.turns.isEmpty { LoadingBarsView() }
                        if let origin = model.forkedFrom { forkedLine(origin) }
                        if model.hasMoreBefore { earlierMessages }
                        switchFailures(after: nil)
                        if rows.isEmpty { timelineTail(for: rows) }
                    }
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .padding(.bottom, CoveTheme.Size.turnGap)
                }
                ForEach(rows) { row in
                    let last = row.id == rows.lastRowID
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                        switch row {
                        case .turn(_, let turn):
                            turnView(turn, dimmed: dimmed.contains(turn.id))
                            switchFailures(after: turn.id)
                        case .pending(let message):
                            if let change = model.switchedInputs[message.id] { ModelSwitchBanner(change: change) }
                            sendingView(message)
                        }
                        if last { timelineTail(for: rows) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .errorMotion(last && (model.failure != nil || model.header.dotState == .error))
                    .background(TimelineListLine(scroll: scroll, id: row.id))
                    .padding(.bottom, CoveTheme.Size.turnGap)
                }
                Color.clear.frame(height: CoveTheme.Space.s2 + scroll.extraHeight).id(TimelineListScroll.endID)
            }
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .selectionDisabled()
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        .buttonStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .all)
        .background(CoveTheme.Colors.win)
    }

    var body: some View {
        let rows = TimelineRows(turns: model.turns, messages: model.sendingMessages)
        ScrollViewReader { proxy in
            timeline(rows)
                .opacity(scroll.waitingForHistory || scroll.landing ? 0 : 1)
                .accessibilityHidden(scroll.waitingForHistory || scroll.landing)
                .allowsHitTesting(!scroll.waitingForHistory && !scroll.landing)
                .overlay(alignment: .top) {
                    if scroll.waitingForHistory {
                        LoadingBarsView()
                            .padding(.horizontal, CoveTheme.Space.s2)
                            .padding(.top, CoveTheme.Space.s1Half)
                    }
                }
                .environment(
                    \.prepareStepToggle,
                    PrepareStepToggle { closing in
                        scroll.prepareToggle(closing: closing)
                    }
                )
                .environment(stepReveal)
                .onScrollGeometryChange(for: TimelineViewport.self) {
                    TimelineViewport($0)
                } action: { old, now in
                    scroll.moved(from: old, to: now, model: model, rows: rows)
                }
                .onScrollPhaseChange { _, phase in
                    scroll.phaseChanged(to: phase, model: model, rows: rows)
                }
                .onChange(of: model.isSubscribing, initial: true) {
                    scroll.open(model, rows: rows, proxy: proxy)
                }
                .onDisappear { scroll.detach() }
                .onChange(of: rows.map(\.id)) { old, _ in
                    scroll.rowsChanged(from: old.first, rows: rows, model: model, proxy: proxy)
                }
                .onChange(of: model.notificationReceipt, initial: true) {
                    guard let receipt = model.takeNotificationReceipt(),
                        rows.contains(where: { $0.id == receipt.rowID })
                    else { return }
                    scroll.go(
                        to: .init(rowID: receipt.rowID, lineID: receipt.receiptID, gap: CoveTheme.Space.s2))
                }
                .onChange(of: model.latestSentInputID) { _, id in
                    if id != nil { scroll.followEnd(model) }
                }
                .onChange(of: model.turns.last, initial: true) { previous, last in
                    if previous != nil, previous != last { scroll.outputChanged() }
                    scroll.showAnswer(of: model, rows: rows, active: scenePhase == .active)
                }
                .onChange(of: model.isBehind) { _, behind in
                    if !behind { scroll.caughtUp() }
                    scroll.showAnswer(of: model, rows: rows, active: scenePhase == .active)
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .background { scroll.leave() }
                    if phase == .active { scroll.caughtUp() }
                    scroll.showAnswer(of: model, rows: rows, active: phase == .active)
                }
        }
        .overlay(alignment: .bottom) {
            ZStack {
                if scroll.showsJump {
                    JumpToEndButton(hasNewOutput: scroll.hasNewOutput) {
                        scroll.followEnd(model)
                    }
                    .padding(.bottom, CoveTheme.Size.popShadow + CoveTheme.Size.popShadowY)
                    // motion: Jump-to-bottom button appearing and disappearing
                    .transition(.opacity)
                }
            }
            // motion: Jump-to-bottom button appearing and disappearing
            .animation(
                reduceMotion
                    ? nil : .smooth(duration: scroll.showsJump ? CoveTheme.Motion.fast : CoveTheme.Motion.quick),
                value: scroll.showsJump
            )
        }
    }
}

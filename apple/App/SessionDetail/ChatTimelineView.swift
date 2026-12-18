import CoveKit
import SwiftUI
import UIKit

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

struct PrepareStepToggle: Sendable {
    var perform: @MainActor @Sendable (Bool) -> Void
}

extension EnvironmentValues {
    @Entry var prepareStepToggle = PrepareStepToggle { _ in }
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
    private static let endID = "timeline-bottom"
    /// Arrival threshold in points for releasing a one-shot `scrollTo(point:)` point once the scroll view reaches it.
    private static let pointReleaseTolerance: CGFloat = 1
    @State private var expandedPlanTOCs: Set<String> = []
    @State private var followsLatest = true
    @State private var foldFloor: CGFloat = 0
    @State private var contentExceedsViewport = false
    @State private var isAtEnd = true
    @State private var hasNewOutput = false
    @State private var viewportHeight: CGFloat = 0
    @State private var readingEarlier = false
    @State private var requestedPage = false
    @State private var scrollPosition = ScrollPosition(idType: String.self)
    @State private var measuredRows = TimelineRowFrames()
    @State private var scrollState = TimelineScrollState()
    @State private var didOpen = false
    @State private var restoring: SessionReadingPosition?
    @State private var restoredTop: CGFloat?
    @State private var locatingReceipt: String?

    @ViewBuilder private func turnView(_ turn: TimelineTurn, index: Int) -> some View {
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
            locatingReceipt: locatingReceipt,
            onReceiptPosition: { id, y in
                guard locatingReceipt == id else { return }
                locatingReceipt = nil
                scrollPosition.scrollTo(point: CGPoint(x: 0, y: max(0, y - CoveTheme.Space.s2)))
            },
            asyncReplyState: { model.asyncReplyState(for: $0) },
            isAsyncDismissed: { model.dismissedAsyncQuestions.contains($0) },
            onReplyAsync: !blocked && model.header.canComposePrompt ? { model.openAsyncReply($0) } : nil,
            onReopenAsync: !blocked && model.header.canComposePrompt ? { model.reopenAsyncQuestion($0) } : nil
        )
        .opacity(isTurnDimmedByPreview(index: index) ? CoveTheme.Opacity.dimmed : 1)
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
                onRetry: model.canRetryOpen ? { Task { await model.subscribe() } } : nil)
        }

    }

    var body: some View {
        let rows = TimelineRows(turns: model.turns, messages: model.sendingMessages)
        let lastRowID = rows.lastRowID
        let hasRows = lastRowID != nil
        ScrollView {
            LazyVStack(alignment: .leading, spacing: CoveTheme.Size.turnGap) {
                if model.isSubscribing && model.turns.isEmpty {
                    LoadingBarsView()
                }
                // components §6: a fork's first line says where it came from, however much history is loaded.
                if let origin = model.forkedFrom {
                    forkedLine(origin)
                }
                if model.hasMoreBefore {
                    earlierMessages
                }

                switchFailures(after: nil)
                ForEach(rows) { row in
                    let last = row.id == lastRowID
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                        switch row {
                        case .turn(let index, let turn):
                            turnView(turn, index: index)
                            switchFailures(after: turn.id)
                        case .pending(let message):
                            if let change = model.switchedInputs[message.id] { ModelSwitchBanner(change: change) }
                            sendingView(message)
                        }
                        if last { timelineTail(for: rows) }
                    }
                    .errorMotion(last && (model.failure != nil || model.header.dotState == .error))
                    .onGeometryChange(for: CGRect.self) { geometry in
                        geometry.frame(in: .named(TimelineRowFrames.space))
                    } action: { frame in
                        measuredRows.frames[row.id] = frame
                        if restoring?.rowID == row.id { alignRestoredRow(frame) }
                    }
                    .onDisappear { measuredRows.frames[row.id] = nil }
                    .id(row.id)
                }
                if lastRowID == nil { timelineTail(for: rows) }
                Color.clear
                    .frame(height: CoveTheme.Space.s2)
                    .id(Self.endID)
            }
            .scrollTargetLayout()
            // Exactly the column's width: the conversation never scrolls sideways, only blocks inside it do.
            .frame(maxWidth: .infinity, minHeight: foldFloor, alignment: .topLeading)
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.top, CoveTheme.Space.s1Half)
            .coordinateSpace(name: TimelineRowFrames.space)
        }
        // Once the scroll view rebuilt with history has done its first real layout and its content runs past the
        // viewport, land on the true bottom edge once instead of relying only on LazyVStack's initial height
        // estimates. Content that fits stays top-aligned: an explicit bottom position put it under the title bar.
        .onScrollGeometryChange(for: Bool.self) { geo in
            geo.containerSize.height > 0 && geo.contentSize.height > geo.containerSize.height + 1
        } action: { _, overflows in
            guard overflows, hasRows, !scrollState.didLandInitialBottom else { return }
            scrollState.didLandInitialBottom = true
            scheduleInitialBottomLanding()
        }
        // Rebuild the scroll view once history arrives so it never jumps from the loading bars to an
        // estimated lazy end row; the first-layout hook above then lands once on the true bottom edge.
        .id(lastRowID == nil)
        .scrollPosition($scrollPosition)
        .onChange(of: hasRows) { _, hasRows in
            guard !hasRows else { return }
            scrollState.resetForEmpty()
            scrollPosition = ScrollPosition(idType: String.self)
        }
        .onDisappear {
            scrollState.resetForDisappear()
        }
        .onChange(of: lastRowID != nil && (model.header.isCached || !model.isSubscribing), initial: true) { _, ready in
            guard ready, !didOpen else { return }
            didOpen = true
            guard let saved = model.readingPosition, !saved.followsBottom,
                rows.contains(where: { $0.id == saved.rowID })
            else { return }
            scrollState.cancelTasks()
            scrollState.clampedTop = nil
            followsLatest = false
            restoring = saved
            if let frame = measuredRows.frames[saved.rowID] {
                alignRestoredRow(frame)
            } else {
                scrollPosition.scrollTo(id: saved.rowID, anchor: .topLeading)
            }
        }
        .onChange(of: model.notificationReceipt, initial: true) {
            guard let target = model.takeNotificationReceipt() else { return }
            // First materialize the lazy row, then align the receipt itself inside a long turn.
            scrollState.cancelTasks()
            scrollState.clampedTop = nil
            didOpen = true
            followsLatest = false
            restoring = nil
            restoredTop = nil
            locatingReceipt = target.receiptID
            if measuredRows.frames[target.rowID] == nil {
                scrollPosition.scrollTo(id: target.rowID, anchor: .topLeading)
            }
        }
        // Changing the content below the tapped row must not pull the end along with it.
        .environment(
            \.prepareStepToggle,
            PrepareStepToggle { closing in
                scrollState.cancelTasks()
                followsLatest = false
                if scrollPosition.edge != nil {
                    scrollPosition = ScrollPosition(idType: String.self)
                }
                // A collapse near the end would otherwise clamp the offset before the row fades.
                if closing {
                    foldFloor = max(0, measuredRows.top + viewportHeight - CoveTheme.Space.s1Half)
                }
            }
        )
        .scrollEdgeEffectStyle(.soft, for: .all)
        .background(CoveTheme.Colors.win)
        .defaultScrollAnchor(.bottomLeading, for: .initialOffset)
        // Keep following changes to the reply and bottom dock until a drag.
        .defaultScrollAnchor(followsLatest ? .bottomLeading : nil, for: .sizeChanges)
        .defaultScrollAnchor(.topLeading, for: .alignment)
        .overlay(alignment: .bottom) {
            if !isAtEnd && contentExceedsViewport {
                JumpToEndButton(hasNewOutput: hasNewOutput) {
                    followEnd()
                }
                .padding(.bottom, CoveTheme.Size.popShadow + CoveTheme.Size.popShadowY)
                // motion: Jump-to-bottom button appearing and disappearing
                .transition(.opacity)
            }
        }
        // motion: Jump-to-bottom button appearing and disappearing
        .animation(
            reduceMotion
                ? nil
                : .smooth(
                    duration: !isAtEnd && contentExceedsViewport ? CoveTheme.Motion.fast : CoveTheme.Motion.quick),
            value: !isAtEnd && contentExceedsViewport
        )
        // `containerSize` is the visible height between the insets (title bar above, bottom area below).
        .onScrollGeometryChange(for: Bool.self) { geo in
            geo.contentOffset.y + geo.contentInsets.top + geo.containerSize.height
                >= geo.contentSize.height - CoveTheme.Space.s2
        } action: { _, atEnd in
            isAtEnd = atEnd
            if atEnd { hasNewOutput = false }
        }
        .onScrollGeometryChange(for: TimelineExtent.self) { geo in
            TimelineExtent(
                height: geo.containerSize.height, overflows: geo.contentSize.height > geo.containerSize.height + 1)
        } action: { previous, current in
            viewportHeight = current.height
            contentExceedsViewport = current.overflows
            // A short conversation may become scrollable as the keyboard appears. An already scrolling
            // one keeps its end via the size-change anchor, without a second adjustment for the same inset.
            if followsLatest && !previous.overflows && current.overflows && current.height < previous.height {
                scrollPosition.scrollTo(id: Self.endID, anchor: .bottomLeading)
            }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            geo.contentOffset.y + geo.contentInsets.top
        } action: { previous, top in
            measuredRows.top = top
            if readingEarlier && foldFloor > 0 {
                foldFloor = min(foldFloor, max(0, top + viewportHeight - CoveTheme.Space.s1Half))
            }
            if let restoredTop, abs(top - restoredTop) <= Self.pointReleaseTolerance {
                // Release the one-time point. Reapplying it after a live update would count the insets twice.
                self.restoredTop = nil
                scrollPosition = ScrollPosition(idType: String.self)
            }
            if let clampedTop = scrollState.clampedTop, abs(top - clampedTop) <= Self.pointReleaseTolerance {
                scrollState.clampedTop = nil
                scrollPosition = ScrollPosition(idType: String.self)
            }
            guard readingEarlier, !requestedPage, top < previous, top <= viewportHeight,
                model.hasMoreBefore, !model.isLoadingHistory, !model.historyFailed
            else { return }
            requestedPage = true
            Task { await model.loadOlderHistory() }
        }
        .onScrollGeometryChange(for: TimelineScrollRule.Action.self) { geo in
            guard hasRows else { return .none }
            return TimelineScrollRule.recoveryAction(
                contentOffsetX: geo.contentOffset.x,
                leadingInset: geo.contentInsets.leading,
                contentOffsetY: geo.contentOffset.y,
                contentHeight: geo.contentSize.height,
                topInset: geo.contentInsets.top,
                viewportHeight: geo.containerSize.height,
                followsLatest: followsLatest,
                isInteracting: scrollState.isInteracting,
                isRestoring: isRestoringTarget
            )
        } action: { _, action in
            handleScrollRecovery(action)
        }
        .onScrollPhaseChange { previous, phase, context in
            scrollState.isInteracting = phase == .tracking || phase == .interacting || phase == .decelerating
            // Layout changes from streamed text are not a decision to read older messages.
            if phase == .interacting {
                scrollState.cancelTasks()
                scrollState.clampedTop = nil
                didOpen = true
                restoring = nil
                restoredTop = nil
                locatingReceipt = nil
                readingEarlier = true
                requestedPage = false
                followsLatest = false
            } else if phase == .idle && (previous == .interacting || previous == .decelerating) {
                readingEarlier = false
                let geometry = context.geometry
                let top = geometry.contentOffset.y + geometry.contentInsets.top
                let atBottom = top + geometry.containerSize.height >= geometry.contentSize.height - CoveTheme.Space.s2
                followsLatest = atBottom
                rememberPosition(at: top, in: rows)
                if hasRows {
                    let action = TimelineScrollRule.recoveryAction(
                        contentOffsetX: geometry.contentOffset.x,
                        leadingInset: geometry.contentInsets.leading,
                        contentOffsetY: geometry.contentOffset.y,
                        contentHeight: geometry.contentSize.height,
                        topInset: geometry.contentInsets.top,
                        viewportHeight: geometry.containerSize.height,
                        followsLatest: atBottom,
                        isInteracting: false,
                        isRestoring: isRestoringTarget
                    )
                    handleScrollRecovery(action)
                }
            }
        }
        .onChange(of: model.latestSentInputID) { _, id in
            if id != nil { followEnd() }
        }
        .onChange(of: model.turns.last) { previous, _ in
            if previous != nil && !followsLatest { hasNewOutput = true }
        }
    }

    /// Between two steps of a running turn whose latest item sits in a process group, that group's line says what
    /// happens now (components §6 “Process group”): a Working row under it would come and go with every step.
    private func betweenSteps(in turn: TimelineTurn) -> String? {
        guard turn.id == liveTurnID, turn.endsInProcessGroup, !turn.hasInlineRunningWork, model.header.isWorking,
            !model.header.isStarting, model.resumingSince == nil, !blocked, model.pendingCard == nil,
            !model.header.startupBlocked
        else { return nil }
        return model.isInterrupting ? String(localized: "Interrupting") : String(localized: "Thinking")
    }

    private func progressLabel(_ activity: TurnActivity?) -> String? {
        if model.isInterrupting { return String(localized: "Interrupting") }
        if model.header.isStarting, !model.header.agentName.isEmpty {
            return String(localized: "Starting \(model.header.agentName)")
        }
        return activity.map(ToolLabels.progress) ?? model.header.activityDetail
    }

    private var isRestoringTarget: Bool {
        restoring != nil || restoredTop != nil || locatingReceipt != nil || model.notificationReceipt != nil
            || (!didOpen && model.readingPosition?.followsBottom == false)
    }

    private var canAutoLandAtBottom: Bool {
        followsLatest && !scrollState.isInteracting && !isRestoringTarget
    }

    private func scheduleInitialBottomLanding() {
        scrollState.cancelInitialLanding()
        guard canAutoLandAtBottom else { return }
        scrollState.initialLandingTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, canAutoLandAtBottom else { return }
            scrollPosition = ScrollPosition(idType: String.self)
            await Task.yield()
            guard !Task.isCancelled, canAutoLandAtBottom else { return }
            scrollPosition.scrollTo(edge: .bottom)
        }
    }

    private func handleScrollRecovery(_ action: TimelineScrollRule.Action) {
        guard let recovery = TimelineScrollState.PendingRecovery(action) else {
            scrollState.cancelRecovery()
            return
        }
        if scrollState.didRecoverBlankViewport {
            guard scrollState.recoveryTask != nil, scrollState.pendingRecovery != recovery else { return }
            scrollState.recoveryTask?.cancel()
        }
        scrollState.didRecoverBlankViewport = true
        scrollState.pendingRecovery = recovery
        scrollState.recoveryTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled else { return }
            scrollState.recoveryTask = nil
            scrollState.pendingRecovery = nil
            guard !scrollState.isInteracting, !isRestoringTarget else {
                scrollState.didRecoverBlankViewport = false
                return
            }
            switch recovery {
            case .scrollToBottom:
                scrollState.clampedTop = nil
                scrollPosition.scrollTo(edge: .bottom)
            case .clamp(let y):
                scrollState.clampedTop = y
                scrollPosition.scrollTo(point: CGPoint(x: 0, y: y))
            }
        }
    }

    private func followEnd() {
        scrollState.cancelTasks()
        scrollState.clampedTop = nil
        locatingReceipt = nil
        didOpen = true
        restoring = nil
        restoredTop = nil
        foldFloor = 0
        followsLatest = true
        hasNewOutput = false
        model.readingPosition = nil
        scrollPosition.scrollTo(id: Self.endID, anchor: .bottomLeading)
    }

    /// First locate the stable ID in the lazy stack, then use its measured origin to recover the clipped line.
    private func alignRestoredRow(_ frame: CGRect) {
        guard let saved = restoring else { return }
        restoring = nil
        let top = max(0, frame.minY - saved.offset)
        restoredTop = top
        scrollPosition.scrollTo(point: CGPoint(x: 0, y: top))
    }

    private func rememberPosition(at top: CGFloat, in rows: TimelineRows) {
        guard let (id, frame) = measuredRows.firstVisible(at: top) else { return }
        model.readingPosition = SessionReadingPosition(
            rowID: id,
            offset: frame.minY - top,
            followsBottom: followsLatest,
            turnPosition: rows.anchorTurnPosition(forRowID: id)
        )
    }
}

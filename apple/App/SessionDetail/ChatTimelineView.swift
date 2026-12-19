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
    /// However a scroll target is held up, it ends by then: while one is active, the self-heal waits.
    private static let targetLifetime: Duration = .seconds(2)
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
    @State private var target: TimelineScrollTarget?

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
            locatingReceipt: target?.receiptID,
            onReceiptPosition: { id, y in
                guard target?.receiptID == id else { return }
                measuredRows.receiptY = y
                scrollState.afterLayout { advanceTarget() }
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
                // The column's margins sit inside each row: every row starts at the content's leading edge, so
                // scrolling to one never moves the conversation sideways.
                Group {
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
                }
                .padding(.horizontal, CoveTheme.Space.s2)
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
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .errorMotion(last && (model.failure != nil || model.header.dotState == .error))
                    .onGeometryChange(for: CGRect.self) { geometry in
                        geometry.frame(in: .named(TimelineRowFrames.space))
                    } action: { frame in
                        measuredRows.frames[row.id] = frame
                        guard target?.rowID == row.id, target?.receiptID == nil else { return }
                        scrollState.afterLayout { advanceTarget() }
                    }
                    .onDisappear { measuredRows.frames[row.id] = nil }
                    .id(row.id)
                }
                if lastRowID == nil { Group { timelineTail(for: rows) }.padding(.horizontal, CoveTheme.Space.s2) }
                Color.clear
                    .frame(height: CoveTheme.Space.s2)
                    .id(Self.endID)
            }
            .scrollTargetLayout()
            .frame(maxWidth: .infinity, minHeight: foldFloor, alignment: .topLeading)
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
            landAtBottom()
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
            scrollState.startOver()
            followsLatest = false
            go(to: TimelineScrollTarget(rowID: saved.rowID, gap: saved.offset))
        }
        .onChange(of: model.notificationReceipt, initial: true) {
            guard let receipt = model.takeNotificationReceipt(), rows.contains(where: { $0.id == receipt.rowID })
            else { return }
            scrollState.startOver()
            didOpen = true
            followsLatest = false
            measuredRows.receiptY = nil
            go(to: TimelineScrollTarget(rowID: receipt.rowID, receiptID: receipt.receiptID, gap: CoveTheme.Space.s2))
        }
        // Changing the content below the tapped row must not pull the end along with it.
        .environment(
            \.prepareStepToggle,
            PrepareStepToggle { closing in
                scrollState.cancelTasks()
                target = nil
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
        // Opening at a reading position or a receipt starts from the top, not from the end's estimates.
        .defaultScrollAnchor(
            model.readingPosition?.followsBottom == false || model.notificationReceipt != nil
                ? .topLeading : .bottomLeading, for: .initialOffset
        )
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
        .onScrollGeometryChange(for: TimelinePlace.self) {
            TimelinePlace($0)
        } action: { previous, place in
            let top = place.top
            measuredRows.top = top
            measuredRows.maxTop = place.maxTop
            if readingEarlier && foldFloor > 0 {
                foldFloor = min(foldFloor, max(0, top + viewportHeight - CoveTheme.Space.s1Half))
            }
            // Release a one-time point once there: applied again after a live update, it would move the view.
            if scrollState.arrived(at: place, tolerance: Self.pointReleaseTolerance) {
                scrollPosition = ScrollPosition(idType: String.self)
            }
            if target != nil { advanceTarget() }
            // Following, the view lands on an end that moved on without it.
            if hasRows, scrollState.recoveryTask == nil,
                TimelineScrollRule.landsOnTheEnd(
                    previousTop: previous.top, previousMaxTop: previous.maxTop, top: top, maxTop: place.maxTop,
                    followsLatest: followsLatest)
            {
                landAtBottom()
            }
            guard readingEarlier, !requestedPage, top < previous.top, top <= viewportHeight,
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
                scrollState.startOver()
                didOpen = true
                target = nil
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

    private var isRestoringTarget: Bool {
        target != nil || model.notificationReceipt != nil || (!didOpen && model.readingPosition?.followsBottom == false)
    }

    private var canAutoLandAtBottom: Bool {
        followsLatest && !scrollState.isInteracting && !isRestoringTarget
    }

    /// To the content's bottom edge, which the scroll view finds from the rows it lays out there.
    private func landAtBottom() {
        scrollState.cancelLanding()
        guard canAutoLandAtBottom else { return }
        scrollState.landingTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, canAutoLandAtBottom else { return }
            scrollPosition = ScrollPosition(idType: String.self)
            await Task.yield()
            guard !Task.isCancelled, canAutoLandAtBottom else { return }
            scrollState.clampedTop = nil
            scrollPosition.scrollTo(edge: .bottom)
        }
    }

    private func handleScrollRecovery(_ action: TimelineScrollRule.Action) {
        guard let recovery = TimelineScrollState.PendingRecovery(action) else {
            // Estimates that grew under a view past the end make it look inside again while it shows nothing: the
            // way back to the end, once on its way, goes on.
            if scrollState.pendingRecovery != .scrollToBottom { scrollState.cancelRecovery() }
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
            scrollState.clampedTop = nil
            switch recovery {
            case .scrollToBottom:
                // Back at the end, the view follows it, holding the edge while the rows there settle.
                followsLatest = true
                model.readingPosition = nil
                scrollPosition.scrollTo(edge: .bottom)
            case .clamp(let y):
                scrollState.clampedTop = y
                scrollPosition.scrollTo(point: CGPoint(x: 0, y: y))
            }
        }
    }

    private func followEnd() {
        scrollState.startOver()
        didOpen = true
        target = nil
        foldFloor = 0
        followsLatest = true
        hasNewOutput = false
        model.readingPosition = nil
        scrollPosition.scrollTo(id: Self.endID, anchor: .bottomLeading)
    }

    /// A row not laid out yet is first brought on screen by its ID; from then on its measured line leads.
    private func go(to newTarget: TimelineScrollTarget) {
        target = newTarget
        scrollState.endTarget(after: Self.targetLifetime) {
            guard target != nil else { return }
            target = nil
            scrollPosition = ScrollPosition(idType: String.self)
        }
        if measuredRows.frames[newTarget.rowID] == nil {
            scrollPosition.scrollTo(id: newTarget.rowID, anchor: .topLeading)
        } else {
            scrollState.afterLayout { advanceTarget() }
        }
    }

    private func advanceTarget() {
        guard var current = target, !scrollState.isInteracting else { return }
        let line = current.receiptID == nil ? measuredRows.frames[current.rowID]?.minY : measuredRows.receiptY
        switch current.next(lineY: line, top: measuredRows.top, maxTop: measuredRows.maxTop) {
        case .wait:
            return
        case .scroll(let top):
            target = current
            scrollPosition.scrollTo(point: CGPoint(x: 0, y: top))
        case .done:
            target = nil
            scrollPosition = ScrollPosition(idType: String.self)
        }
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

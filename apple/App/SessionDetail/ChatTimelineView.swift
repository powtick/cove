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
                scrollPosition.scrollTo(y: max(0, y - CoveTheme.Space.s2))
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
            .frame(minHeight: foldFloor, alignment: .top)
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.top, CoveTheme.Space.s1Half)
            .coordinateSpace(name: TimelineRowFrames.space)
        }
        // A new scroll view once the history is in: its first layout already holds the turns, so the initial
        // anchor puts it at the end. Opened over the loading bars instead, it had to jump to an end row the lazy
        // stack had only estimated, and landed on nothing when the real heights came in shorter.
        .id(lastRowID == nil)
        .scrollPosition($scrollPosition)
        .onChange(of: lastRowID != nil && (model.header.isCached || !model.isSubscribing), initial: true) { _, ready in
            guard ready, !didOpen else { return }
            didOpen = true
            guard let saved = model.readingPosition, !saved.followsBottom,
                rows.contains(where: { $0.id == saved.rowID })
            else { return }
            followsLatest = false
            restoring = saved
            if let frame = measuredRows.frames[saved.rowID] {
                alignRestoredRow(frame)
            } else {
                scrollPosition.scrollTo(id: saved.rowID, anchor: .top)
            }
        }
        .onChange(of: model.notificationReceipt, initial: true) {
            guard let target = model.takeNotificationReceipt() else { return }
            // First materialize the lazy row, then align the receipt itself inside a long turn.
            didOpen = true
            followsLatest = false
            restoring = nil
            restoredTop = nil
            locatingReceipt = target.receiptID
            if measuredRows.frames[target.rowID] == nil {
                scrollPosition.scrollTo(id: target.rowID, anchor: .top)
            }
        }
        // Changing the content below the tapped row must not pull the end along with it.
        .environment(
            \.prepareStepToggle,
            PrepareStepToggle { closing in
                followsLatest = false
                // A collapse near the end would otherwise clamp the offset before the row fades.
                if closing {
                    foldFloor = max(0, measuredRows.top + viewportHeight - CoveTheme.Space.s1Half)
                }
            }
        )
        .scrollEdgeEffectStyle(.soft, for: .all)
        .background(CoveTheme.Colors.win)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        // Keep following changes to the reply and bottom dock until a drag.
        .defaultScrollAnchor(followsLatest ? .bottom : nil, for: .sizeChanges)
        .defaultScrollAnchor(.top, for: .alignment)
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
                scrollPosition.scrollTo(id: Self.endID, anchor: .bottom)
            }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            geo.contentOffset.y + geo.contentInsets.top
        } action: { previous, top in
            measuredRows.top = top
            if readingEarlier && foldFloor > 0 {
                foldFloor = min(foldFloor, max(0, top + viewportHeight - CoveTheme.Space.s1Half))
            }
            if let restoredTop, abs(top - restoredTop) <= 1 {
                // Release the one-time point. Reapplying it after a live update would count the insets twice.
                self.restoredTop = nil
                scrollPosition = ScrollPosition(idType: String.self)
            }
            guard readingEarlier, !requestedPage, top < previous, top <= viewportHeight,
                model.hasMoreBefore, !model.isLoadingHistory, !model.historyFailed
            else { return }
            requestedPage = true
            Task { await model.loadOlderHistory() }
        }
        .onScrollPhaseChange { previous, phase, context in
            // Layout changes from streamed text are not a decision to read older messages.
            if phase == .interacting {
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
                followsLatest = top + geometry.containerSize.height >= geometry.contentSize.height - CoveTheme.Space.s2
                rememberPosition(at: top, in: rows)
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

    private func followEnd() {
        locatingReceipt = nil
        didOpen = true
        restoring = nil
        restoredTop = nil
        foldFloor = 0
        followsLatest = true
        hasNewOutput = false
        model.readingPosition = nil
        scrollPosition.scrollTo(id: Self.endID, anchor: .bottom)
    }

    /// First locate the stable ID in the lazy stack, then use its measured origin to recover the clipped line.
    private func alignRestoredRow(_ frame: CGRect) {
        guard let saved = restoring else { return }
        restoring = nil
        let top = max(0, frame.minY - saved.offset)
        restoredTop = top
        scrollPosition.scrollTo(y: top)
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

    private var liveTurnID: String? {
        TimelineTurn.liveID(in: model.turns, isWorking: model.header.isWorking)
    }

    /// Whether the bottom area is saying the session can't send (after its delay); both read the model's one gate.
    private var blocked: Bool {
        model.header.isCached || model.visibleComposerBlock != nil
    }

    /// components §6: no “Rewind to Here” while running, only copy while the device is out of reach.
    private var canRewind: Bool {
        model.header.capabilities.canRewind && !model.header.isWorking && !blocked
    }

    private var canFork: Bool {
        model.header.capabilities.canFork && !blocked
    }

    private func rewindAction(_ turnID: String) -> (() -> Void)? {
        guard canRewind else { return nil }
        return { Task { await model.previewRewind(to: turnID) } }
    }

    private func forkAction(_ turnID: String) -> (() -> Void)? {
        guard canFork else { return nil }
        return { Task { await model.previewFork(at: turnID) } }
    }

    @ViewBuilder
    private var earlierMessages: some View {
        if model.isLoadingHistory {
            LoadingBarsView()
        } else if model.historyFailed {
            HStack(spacing: CoveTheme.Space.s1) {
                Text("Couldn't load earlier messages")
                    .fixedSize(horizontal: false, vertical: true)
                Button {
                    Task { await model.loadOlderHistory() }
                } label: {
                    Text("Retry").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.cove)
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
        }
    }

    /// components §6: a fork's first line, “Forked from ‘original title’”, the title opening that session.
    private func forkedLine(_ origin: SessionForkOrigin) -> some View {
        let title = PeerLine.title(origin.title, id: origin.sessionID)
        return HStack(spacing: CoveTheme.Space.tight) {
            Image(systemName: "arrow.triangle.branch")
                .accessibilityHidden(true)
            PeerLine(
                text: AttributedString(localized: "Forked from \u{201C}\(title)\u{201D}"),
                sessionID: origin.sessionID, onOpenSession: onOpenSession
            )
            .lineLimit(1)
            .truncationMode(.middle)
        }
        .font(CoveTheme.Typography.footnote)
        .foregroundStyle(CoveTheme.Colors.text3)
    }

    private func isTurnDimmedByPreview(index: Int) -> Bool {
        guard let preview = model.activePreview else { return false }
        guard let anchorIndex = model.turns.firstIndex(where: { $0.id == preview.anchorTurnID }) else {
            return false
        }
        return index > anchorIndex
    }

    private func previewDivider(_ preview: HistoryActionPreview) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Image(
                systemName: {
                    if case .rewind = preview { return "arrow.uturn.backward" }
                    return "arrow.triangle.branch"
                }()
            )
            .font(CoveTheme.Typography.footnote)
            Text(
                {
                    if case .rewind = preview { return String(localized: "Rewind to Here") }
                    return String(localized: "Fork from Here")
                }()
            )
            .font(CoveTheme.Typography.footnoteMedium)
            Rectangle()
                .fill(CoveTheme.Colors.lineStrong)
                .frame(height: CoveTheme.Size.hairline)
        }
        .foregroundStyle(CoveTheme.Colors.text2)
        .padding(.vertical, CoveTheme.Space.tight)
    }
}

private struct TimelineExtent: Equatable {
    let height: CGFloat
    let overflows: Bool
}

/// Content coordinates stay fixed during a drag. Only laid-out rows need tracking, outside view observation.
final class TimelineRowFrames {
    static let space = "timeline-row-frames"
    var frames: [String: CGRect] = [:]
    var top: CGFloat = 0

    func firstVisible(at top: CGFloat) -> (String, CGRect)? {
        frames.lazy.filter { $0.value.maxY > top }.min { $0.value.minY < $1.value.minY }
    }
}

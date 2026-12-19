import CoveKit
import SwiftUI

struct PrepareStepToggle: Sendable {
    var perform: @MainActor @Sendable (Bool) -> Void
}

extension EnvironmentValues {
    @Entry var prepareStepToggle = PrepareStepToggle { _ in }
}

extension ChatTimelineView {
    var liveTurnID: String? {
        TimelineTurn.liveID(in: model.turns, isWorking: model.header.isWorking)
    }

    /// Whether the bottom area is saying the session can't send (after its delay); both read the model's one gate.
    var blocked: Bool {
        model.header.isCached || model.visibleComposerBlock != nil
    }

    /// components §6: no “Rewind to Here” while running, only copy while the device is out of reach.
    var canRewind: Bool {
        model.header.capabilities.canRewind && !model.header.isWorking && !blocked
    }

    var canFork: Bool {
        model.header.capabilities.canFork && !blocked
    }

    /// Between two steps of a running turn whose latest item sits in a process group, that group's line says what
    /// happens now (components §6 “Process group”): a Working row under it would come and go with every step.
    func betweenSteps(in turn: TimelineTurn) -> String? {
        guard turn.id == liveTurnID, turn.endsInProcessGroup, !turn.hasInlineRunningWork, model.header.isWorking,
            !model.header.isStarting, model.resumingSince == nil, !blocked, model.pendingCard == nil,
            !model.header.startupBlocked
        else { return nil }
        return model.isInterrupting ? String(localized: "Interrupting") : String(localized: "Thinking")
    }

    func progressLabel(_ activity: TurnActivity?) -> String? {
        if model.isInterrupting { return String(localized: "Interrupting") }
        if model.header.isStarting, !model.header.agentName.isEmpty {
            return String(localized: "Starting \(model.header.agentName)")
        }
        return activity.map(ToolLabels.progress) ?? model.header.activityDetail
    }

    func rewindAction(_ turnID: String) -> (() -> Void)? {
        guard canRewind else { return nil }
        return { Task { await model.previewRewind(to: turnID) } }
    }

    func forkAction(_ turnID: String) -> (() -> Void)? {
        guard canFork else { return nil }
        return { Task { await model.previewFork(at: turnID) } }
    }

    @ViewBuilder
    var earlierMessages: some View {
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
    func forkedLine(_ origin: SessionForkOrigin) -> some View {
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

    func isTurnDimmedByPreview(index: Int) -> Bool {
        guard let preview = model.activePreview else { return false }
        guard let anchorIndex = model.turns.firstIndex(where: { $0.id == preview.anchorTurnID }) else {
            return false
        }
        return index > anchorIndex
    }

    func previewDivider(_ preview: HistoryActionPreview) -> some View {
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

struct TimelineExtent: Equatable {
    let height: CGFloat
    let overflows: Bool
}

/// Where the view is, in content coordinates: the visible top, how far the leading edge sits sideways (0 at rest),
/// and the furthest top the content allows now.
struct TimelinePlace: Equatable {
    let top: CGFloat
    let sideways: CGFloat
    let maxTop: CGFloat

    init(_ geometry: ScrollGeometry) {
        top = geometry.contentOffset.y + geometry.contentInsets.top
        sideways = geometry.contentOffset.x + geometry.contentInsets.leading
        maxTop = max(0, geometry.contentSize.height - geometry.containerSize.height)
    }
}

/// Content coordinates stay fixed during a drag. Only laid-out rows need tracking, outside view observation.
final class TimelineRowFrames {
    static let space = "timeline-row-frames"
    var frames: [String: CGRect] = [:]
    var top: CGFloat = 0
    var maxTop: CGFloat = 0
    /// The origin of the receipt a notification opened, once laid out.
    var receiptY: CGFloat?

    func firstVisible(at top: CGFloat) -> (String, CGRect)? {
        frames.lazy.filter { $0.value.maxY > top }.min { $0.value.minY < $1.value.minY }
    }
}

/// Non-visual scroll landing and self-heal bookkeeping, kept outside SwiftUI view observation.
@MainActor
final class TimelineScrollState {
    enum PendingRecovery: Equatable {
        case scrollToBottom
        case clamp(y: CGFloat)

        init?(_ action: TimelineScrollRule.Action) {
            switch action {
            case .none: return nil
            case .scrollToBottom: self = .scrollToBottom
            case .clamp(let y): self = .clamp(y: y)
            }
        }
    }

    var isInteracting = false
    var didLandInitialBottom = false
    var didRecoverBlankViewport = false
    var clampedTop: CGFloat?
    var pendingRecovery: PendingRecovery?
    var landingTask: Task<Void, Never>?
    var recoveryTask: Task<Void, Never>?
    var afterLayoutTask: Task<Void, Never>?
    var targetDeadline: Task<Void, Never>?

    func cancelLanding() {
        landingTask?.cancel()
        landingTask = nil
    }

    func cancelRecovery() {
        recoveryTask?.cancel()
        recoveryTask = nil
        pendingRecovery = nil
        didRecoverBlankViewport = false
    }

    func cancelTasks() {
        cancelLanding()
        cancelRecovery()
        afterLayoutTask?.cancel()
        afterLayoutTask = nil
        targetDeadline?.cancel()
        targetDeadline = nil
    }

    /// Cancels every pending landing, recovery and target step, and forgets the one-time point.
    func startOver() {
        cancelTasks()
        clampedTop = nil
    }

    /// Runs `end` after `lifetime` unless cancelled first, replacing an earlier one.
    func endTarget(after lifetime: Duration, _ end: @escaping @MainActor () -> Void) {
        targetDeadline?.cancel()
        targetDeadline = Task { @MainActor in
            try? await Task.sleep(for: lifetime)
            guard !Task.isCancelled else { return }
            end()
        }
    }

    /// Runs `body` one main-queue turn from now, once the layout in progress has landed, replacing a run not yet
    /// started: a row reached by ID first reports where SwiftUI estimated it while that scroll lands.
    func afterLayout(_ body: @escaping @MainActor () -> Void) {
        afterLayoutTask?.cancel()
        afterLayoutTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled else { return }
            body()
        }
    }

    /// Whether the one-time point (`clampedTop`, its leading edge at 0 too) has been reached at `place`; a reached
    /// one is cleared.
    func arrived(at place: TimelinePlace, tolerance: CGFloat) -> Bool {
        guard let clampedTop, abs(place.top - clampedTop) <= tolerance, abs(place.sideways) <= tolerance else {
            return false
        }
        self.clampedTop = nil
        return true
    }

    func resetForDisappear() {
        cancelTasks()
        isInteracting = false
        clampedTop = nil
    }

    func resetForEmpty() {
        cancelTasks()
        didLandInitialBottom = false
        clampedTop = nil
    }
}

/// The last line while a turn runs (components §6“Working”): what it is doing and the time, with a highlight sweeping
/// over the words (still, in `text2`, with Reduce Motion).
struct WorkingStatusRow: View {
    let detail: String?
    let sinceISO: String?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            HStack(spacing: CoveTheme.Space.s1) {
                Text(detail.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Working"))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let sinceISO, !sinceISO.isEmpty {
                    Text(TimeFormatter.runTimer(sinceISO: sinceISO, now: context.date))
                        .monospacedDigit()
                        .fixedSize()
                }
            }
            .font(CoveTheme.Typography.body)
            .coveShimmer()
            .frame(minHeight: CoveTheme.Size.hit, alignment: .leading)
        }
    }
}

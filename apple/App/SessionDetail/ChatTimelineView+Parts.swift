import CoveKit
import SwiftUI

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

/// Content coordinates stay fixed during a drag. Only laid-out rows need tracking, outside view observation.
final class TimelineRowFrames {
    static let space = "timeline-row-frames"
    var frames: [String: CGRect] = [:]
    var top: CGFloat = 0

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
    var initialLandingTask: Task<Void, Never>?
    var recoveryTask: Task<Void, Never>?

    func cancelInitialLanding() {
        initialLandingTask?.cancel()
        initialLandingTask = nil
    }

    func cancelRecovery() {
        recoveryTask?.cancel()
        recoveryTask = nil
        pendingRecovery = nil
        didRecoverBlankViewport = false
    }

    func cancelTasks() {
        cancelInitialLanding()
        cancelRecovery()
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

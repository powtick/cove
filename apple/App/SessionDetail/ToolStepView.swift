import CoveKit
import SwiftUI

/// A turn's steps, folded behind “Worked for 2m 14s ›” once the turn ends (`components.md` §6); the running turn
/// lists them one by one in real chronological order without merging.
struct TurnStepsView: View {
    let turnID: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let steps: [TurnStep]
    let showsDuration: Bool
    let isLive: Bool
    let durationSeconds: Double?
    @Binding var expandedTurns: Set<String>
    @Binding var expandedSteps: Set<String>
    let onOpenToolReader: (TimelineToolCall) -> Void
    let onOpenSession: (String) -> Void

    private var isTurnExpanded: Bool {
        isLive || durationSeconds == nil || expandedTurns.contains(turnID)
    }

    private var visibleSteps: [TurnStep] {
        isTurnExpanded ? steps : steps.filter(\.staysVisible)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsDuration, !isLive, let duration = durationSeconds {
                StepRowButton(isExpanded: isTurnExpanded) {
                    toggle(turnID, in: &expandedTurns)
                } label: {
                    Text(String(localized: "Worked for \(CoveCopy.duration(seconds: duration))"))
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }

            ForEach(visibleSteps) { step in
                switch step {
                case .commentary(_, let text, let streaming):
                    if !text.isEmpty {
                        ChatMarkdownView(markdown: text, streaming: streaming)
                            .padding(
                                .top, step.id == steps.first?.id && (!showsDuration || isLive) ? 0 : CoveTheme.Space.s2
                            )
                            .padding(.bottom, step.id == steps.last?.id ? 0 : CoveTheme.Space.s2)
                    }
                case .created(let row):
                    Button {
                        onOpenSession(row.peer.id)
                    } label: {
                        HStack(spacing: CoveTheme.Space.s1) {
                            Image(systemName: "arrow.turn.down.right")
                            Text("Created \(row.peer.title)")
                                .foregroundStyle(CoveTheme.Colors.text)
                            Text(verbatim: "· \(row.agent) · \(row.device)")
                        }
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .font(CoveTheme.Typography.subheadline)
                        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.cove)
                case .tool(let call):
                    tool(call)
                case .thinking(let id, let text, let isSummary, let durationMs, let streaming, let startedAtISO):
                    ThinkingStepView(
                        text: text,
                        isSummary: isSummary,
                        durationMs: durationMs,
                        isStreaming: streaming,
                        isRunning: isLive && durationMs == nil,
                        startedAtISO: startedAtISO,
                        isExpanded: expandedSteps.contains(id),
                        onToggle: { toggle(id, in: &expandedSteps) }
                    )
                }
            }
        }
    }

    @Environment(BackgroundModel.self) private var background: BackgroundModel?

    @ViewBuilder
    private func tool(_ call: TimelineToolCall) -> some View {
        if let background, let id = call.backgroundID, let entry = background.work[id] {
            BackgroundRow(entry: entry, inList: false)
        } else {
            ToolStepRowView(
                step: call, isExpanded: expandedSteps.contains(call.id),
                onToggle: { toggle(call.id, in: &expandedSteps) },
                onOpenToolReader: { onOpenToolReader(call) }, onOpenSession: onOpenSession)
        }
    }

    @Environment(\.prepareStepToggle) private var prepareToggle
    private func toggle(_ id: String, in set: inout Set<String>) {
        let closing = set.contains(id)
        prepareToggle.perform(closing)
        // motion: Tool row, thinking expanding / collapsing
        withAnimation(reduceMotion ? nil : .smooth(duration: closing ? CoveTheme.Motion.quick : CoveTheme.Motion.fast))
        {
            if closing { set.remove(id) } else { set.insert(id) }
        }
    }
}

/// The tappable line of a step (components §6, phone): the whole row toggles, at least 44 high, the arrow always
/// there and turned down while open.
struct StepRowButton<Label: View>: View {
    let isExpanded: Bool
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.s1) {
                label()
                    .font(CoveTheme.Typography.body)
                    .lineLimit(1)
                Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isExpanded ? .isSelected : [])
    }
}

/// Thinking as a step (components §6):
/// - Visible thinking summaries (`isSummary && !text.isEmpty`) render directly inline in the chronological stream.
/// - Raw reasoning (`!isSummary && !text.isEmpty`) opens in place behind a 2pt `hair` rule.
/// - Redacted/empty reasoning renders a quiet row, shimmering with elapsed time while actively thinking.
struct ThinkingStepView: View {
    let text: String
    let isSummary: Bool
    let durationMs: Int?
    let isStreaming: Bool
    let isRunning: Bool
    let startedAtISO: String?
    let isExpanded: Bool
    let onToggle: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isSummary && !text.isEmpty {
                ChatMarkdownView(markdown: text, streaming: isStreaming, tier: .thinking)
                    .padding(.leading, CoveTheme.Space.s1Half)
                    .overlay(alignment: .leading) {
                        Rectangle()
                            .fill(CoveTheme.Colors.hair)
                            .frame(width: CoveTheme.Size.thinkingRule)
                    }
                    .padding(.vertical, CoveTheme.Space.tight)
            } else if text.isEmpty {
                if isRunning, let since = startedAtISO {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        HStack(spacing: CoveTheme.Space.s1) {
                            Text(title).coveShimmer()
                            Text(TimeFormatter.runTimer(sinceISO: since, now: context.date))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        .font(CoveTheme.Typography.body)
                        .frame(minHeight: CoveTheme.Size.hit, alignment: .leading)
                    }
                } else {
                    Text(title)
                        .font(CoveTheme.Typography.body)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(minHeight: CoveTheme.Size.hit)
                }
            } else {
                StepRowButton(isExpanded: isExpanded, action: onToggle) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "brain")
                            .foregroundStyle(CoveTheme.Colors.text3)
                            .frame(width: CoveTheme.Size.icon)
                        if isRunning {
                            Text(title).coveShimmer()
                        } else {
                            Text(title).foregroundStyle(CoveTheme.Colors.text3)
                        }
                        Spacer(minLength: CoveTheme.Space.tight)
                        if isRunning, let since = startedAtISO {
                            TimelineView(.periodic(from: .now, by: 1)) { context in
                                Text(TimeFormatter.runTimer(sinceISO: since, now: context.date))
                                    .font(CoveTheme.Typography.footnote)
                                    .monospacedDigit()
                                    .foregroundStyle(CoveTheme.Colors.text3)
                            }
                        }
                    }
                }
            }
            if !isSummary && isExpanded && !text.isEmpty {
                ChatMarkdownView(markdown: text, streaming: isStreaming, tier: .thinking)
                    .padding(.leading, CoveTheme.Space.s1Half)
                    .overlay(alignment: .leading) {
                        Rectangle()
                            .fill(CoveTheme.Colors.hair)
                            .frame(width: CoveTheme.Size.thinkingRule)
                    }
                    .padding(.bottom, CoveTheme.Space.s1)
                    // motion: Tool row, thinking expanding / collapsing
                    .transition(.opacity)
            }
        }
    }

    private var title: String {
        guard let durationMs else { return isRunning ? String(localized: "Thinking") : String(localized: "Thought") }
        return String(localized: "Thought for \(CoveCopy.duration(seconds: Double(durationMs) / 1000))")
    }
}

/// One tool row (components §6): icon, what it did, the result on the right; tapped, the details open below.
struct ToolStepRowView: View {
    @Environment(SessionDetailModel.self) private var model: SessionDetailModel?
    let step: TimelineToolCall
    let isExpanded: Bool
    let onToggle: () -> Void
    let onOpenToolReader: () -> Void
    let onOpenSession: (String) -> Void

    private var isRunning: Bool {
        step.status == .running && !step.waitingForAnswer
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StepRowButton(isExpanded: isExpanded, action: onToggle) {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: iconName)
                        .foregroundStyle(isRunning ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3)
                        .frame(width: CoveTheme.Size.icon)
                        .overlay(alignment: .bottomTrailing) {
                            if step.status == .failed { ToolStatusDot(dot: .error) }
                        }
                        .accessibilityHidden(true)
                    if isRunning {
                        Text(step.title)
                            .truncationMode(.middle)
                            .coveShimmer()
                    } else {
                        Text(step.title)
                            .foregroundStyle(CoveTheme.Colors.text2)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: CoveTheme.Space.tight)
                    if step.waitingForAnswer || step.status == .pending {
                        Text("Waiting")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    } else if isRunning, let since = step.startedAtISO {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(TimeFormatter.runTimer(sinceISO: since, now: context.date))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    } else if step.status != .failed && (step.addedCount > 0 || step.removedCount > 0) {
                        DiffCountsBadge(added: step.addedCount, removed: step.removedCount)
                    } else if let ms = step.durationMs {
                        Text(CoveCopy.toolDuration(ms: ms))
                            .font(CoveTheme.Typography.footnote)
                            .monospacedDigit()
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }

            .accessibilityValue(step.status == .failed ? Text("Failed") : Text(verbatim: ""))

            if isExpanded && (!step.parts.isEmpty || step.location != nil) {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    if let location = step.location {
                        FilePathButton(path: location.path, line: location.line)
                    }
                    ForEach(step.parts) { part in
                        ToolPartView(
                            part: part,
                            isFullPage: false,
                            onOpenFullTool: onOpenToolReader,
                            onOpenSession: onOpenSession,
                            loadDiff: model.flatMap { model in
                                guard model.canReadItemContent else { return nil }
                                return { try await model.fullDiff($0, itemID: step.id) }
                            }
                        )
                    }
                }
                .padding(.leading, CoveTheme.Space.s2)
                .padding(.bottom, CoveTheme.Space.s1)
                // motion: Tool row, thinking expanding / collapsing
                .transition(.opacity)
            }
        }
    }

    private var iconName: String {
        switch step.kind {
        case .read: "doc.text"
        case .edit: "pencil"
        case .write: "doc.badge.plus"
        case .execute: "terminal"
        case .think: "brain"
        case .search, .webSearch: "magnifyingglass"
        case .fetch: "globe"
        case .mcp: "powerplug"
        case .task, .todo: "checklist"
        case .other: "wrench"
        }
    }
}

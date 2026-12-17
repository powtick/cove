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
        }
        .buttonStyle(.cove)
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
                        .foregroundStyle(
                            step.status == .failed
                                ? CoveTheme.Colors.err
                                : isRunning ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3
                        )
                        .frame(width: CoveTheme.Size.icon)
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
                    } else if step.status == .failed {
                        Text("Failed")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.err)
                    } else if isRunning, let since = step.startedAtISO {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(TimeFormatter.runTimer(sinceISO: since, now: context.date))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    } else if step.addedCount > 0 || step.removedCount > 0 {
                        DiffCountsBadge(added: step.addedCount, removed: step.removedCount)
                    } else if let ms = step.durationMs {
                        Text(CoveCopy.toolDuration(ms: ms))
                            .font(CoveTheme.Typography.footnote)
                            .monospacedDigit()
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }

            if isExpanded && !step.parts.isEmpty {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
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

/// Renders one detail block of a tool call (ANSI command output, unified diff, matches, todos, or text).
struct ToolPartView: View {
    let part: TimelineToolPart
    let isFullPage: Bool
    let onOpenFullTool: () -> Void
    let onOpenSession: (String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    var loadDiff: ((TimelineDiff) async throws -> TimelineDiff)?
    @State private var fullDiff: TimelineDiff?
    @State private var showAll = false
    @State private var diffFailed = false
    /// components §6“Long content”: each block shows its first 20 lines.
    private static let previewLineLimit = 20

    var body: some View {
        switch part {
        case .command(_, let command, let exitCode, let durationMs, let lines, _, let isTruncated, _):
            let shown = isFullPage ? lines : Array(lines.prefix(Self.previewLineLimit))
            let needsMore = !isFullPage && (isTruncated || lines.count > Self.previewLineLimit)
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        if !command.isEmpty {
                            Text("$ \(command)")
                                .font(CoveTheme.Typography.codeBold)
                                .foregroundStyle(CoveTheme.Colors.text)
                        }
                        ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                            TerminalPalette.line(line, scheme: colorScheme)
                        }
                    }
                    .textSelection(.enabled)
                    .padding(.horizontal, CoveTheme.Space.codeX)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .background(CoveTheme.Colors.term, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
                .overlay {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                        .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
                }

                if exitCode != nil || durationMs != nil {
                    // components §6: “Exit code 1 · 0.4s”.
                    HStack(spacing: CoveTheme.Space.tight) {
                        if let code = exitCode {
                            Text(String(localized: "Exit code \(code)"))
                                .foregroundStyle(code == 0 ? CoveTheme.Colors.text3 : CoveTheme.Colors.err)
                        }
                        if exitCode != nil && durationMs != nil {
                            Text(verbatim: "·").foregroundStyle(CoveTheme.Colors.text3)
                        }
                        if let ms = durationMs {
                            Text(CoveCopy.toolDuration(ms: ms))
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                }

                if needsMore {
                    moreButton(title: String(localized: "Show all \(lines.count) lines"), action: onOpenFullTool)
                }
            }

        case .diff(let diff):
            let file = fullDiff ?? diff
            let fetching = file.canFetch && loadDiff != nil
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                UnifiedDiffView(
                    diff: file, maxLines: isFullPage || showAll ? nil : Self.previewLineLimit, fetching: fetching)
                if fetching {
                    if diffFailed {
                        moreButton(title: String(localized: "Retry")) { diffFailed = false }
                    } else {
                        LoadingBarsView()
                    }
                } else if !isFullPage && !showAll && file.lines.count > Self.previewLineLimit {
                    moreButton(title: String(localized: "Show all \(file.lines.count) lines")) {
                        showAll = true
                    }
                }
            }
            .task(id: fetching && !diffFailed) {
                guard fetching, !diffFailed, let loadDiff else { return }
                do {
                    let loaded = try await loadDiff(diff)
                    try Task.checkCancellation()
                    fullDiff = loaded
                } catch {
                    if !Task.isCancelled { diffFailed = true }
                }
            }

        case .matches(_, let items):
            if items.isEmpty {
                Text("No results")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(isFullPage ? items : Array(items.prefix(Self.previewLineLimit))) { item in
                        VStack(alignment: .leading, spacing: 0) {
                            if let path = item.path {
                                Text(item.line.map { "\(path):\($0)" } ?? path)
                                    .font(CoveTheme.Typography.codeBold)
                                    .foregroundStyle(CoveTheme.Colors.text2)
                            } else if let title = item.title {
                                Text(title)
                                    .font(CoveTheme.Typography.footnoteMedium)
                                    .foregroundStyle(CoveTheme.Colors.text2)
                            }
                            if let preview = item.preview, !preview.isEmpty {
                                Text(preview)
                                    .font(CoveTheme.Typography.code)
                                    .foregroundStyle(CoveTheme.Colors.text)
                                    .lineLimit(isFullPage ? nil : 2)
                            }
                        }
                    }
                    if !isFullPage && items.count > Self.previewLineLimit {
                        moreButton(title: String(localized: "Show all \(items.count) lines"), action: onOpenFullTool)
                    }
                }
                .padding(.horizontal, CoveTheme.Space.codeX)
                .padding(.vertical, CoveTheme.Space.s1)
                .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            }

        case .todo(_, let entries):
            if entries.isEmpty {
                Text("Cleared steps")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(entries) { entry in
                        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                            Image(systemName: todoIcon(entry.status))
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(todoColor(entry.status))
                            Text(entry.text)
                                .font(
                                    entry.status == .inProgress
                                        ? CoveTheme.Typography.subheadlineMedium : CoveTheme.Typography.subheadline
                                )
                                .foregroundStyle(todoTextColor(entry.status))
                            Spacer(minLength: CoveTheme.Space.tight)
                            Text(todoStatusLabel(entry.status))
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(
                                    entry.status == .failed ? CoveTheme.Colors.err : CoveTheme.Colors.text3)
                        }
                    }
                }
            }

        case .text(_, let lines, _, let isTruncated, _):
            let shown = isFullPage ? lines : Array(lines.prefix(Self.previewLineLimit))
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                            TerminalPalette.line(line, scheme: colorScheme)
                        }
                    }
                    .textSelection(.enabled)
                    .padding(.horizontal, CoveTheme.Space.codeX)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))

                if !isFullPage && (isTruncated || lines.count > Self.previewLineLimit) {
                    moreButton(title: String(localized: "Show all \(lines.count) lines"), action: onOpenFullTool)
                }
            }

        case .sessionLink(_, let sessionID, let title):
            Button {
                onOpenSession(sessionID)
            } label: {
                HStack(spacing: CoveTheme.Space.tight) {
                    Image(systemName: "arrow.up.right.square")
                        .font(CoveTheme.Typography.footnote)
                    Text(title ?? sessionID)
                        .font(CoveTheme.Typography.footnoteMedium)
                }
                .foregroundStyle(CoveTheme.Colors.text2)
            }
            .buttonStyle(.cove)

        case .error(_, let message):
            Text(message)
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.err)
                .padding(.horizontal, CoveTheme.Space.codeX)
                .padding(.vertical, CoveTheme.Space.s1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func moreButton(title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.tight) {
                Text(title)
                    .font(CoveTheme.Typography.footnoteMedium)
                Image(systemName: "chevron.right")
                    .font(CoveTheme.Typography.footnote)
            }
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.cove)
    }
}

func todoIcon(_ status: TimelineTodoEntry.Status) -> String {
    switch status {
    case .completed: "checkmark.circle.fill"
    case .inProgress: "circle.inset.filled"
    case .failed: "xmark.circle"
    case .skipped, .cancelled: "minus.circle"
    case .pending: "circle"
    }
}

func todoColor(_ status: TimelineTodoEntry.Status) -> Color {
    switch status {
    case .completed: CoveTheme.Colors.ok
    case .inProgress: CoveTheme.Colors.text
    case .failed: CoveTheme.Colors.err
    case .skipped, .cancelled, .pending: CoveTheme.Colors.text3
    }
}

func todoTextColor(_ status: TimelineTodoEntry.Status) -> Color {
    switch status {
    case .inProgress: CoveTheme.Colors.text
    case .failed: CoveTheme.Colors.err
    case .completed: CoveTheme.Colors.text2
    case .skipped, .cancelled, .pending: CoveTheme.Colors.text3
    }
}

func todoStatusLabel(_ status: TimelineTodoEntry.Status) -> String {
    switch status {
    case .completed: String(localized: "Completed")
    case .inProgress: String(localized: "In progress")
    case .failed: String(localized: "Failed")
    case .skipped: String(localized: "Skipped")
    case .cancelled: String(localized: "Cancelled")
    case .pending: String(localized: "Pending")
    }
}

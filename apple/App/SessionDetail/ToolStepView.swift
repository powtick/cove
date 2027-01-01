import CoveKit
import SwiftUI

/// A turn's process run, folded behind “Worked for 2m 14s ›” once the turn ends (`components.md` §6). Commentary
/// stands alone; the tool calls and thinking between two commentaries draw as one process group line.
struct TurnStepsView: View {
    let turnID: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.prepareStepToggle) private var prepareToggle
    @Environment(StepReveal.self) private var reveal: StepReveal?
    @Environment(BackgroundModel.self) private var background: BackgroundModel?
    let blocks: [TurnBlock]
    let activity: TurnActivity?
    /// Set while this running turn sits between two steps of its last group (`ProcessGroupRow.betweenSteps`).
    var betweenSteps: String?
    let showsDuration: Bool
    let isLive: Bool
    let durationSeconds: Double?
    @Binding var expandedTurns: Set<String>
    @Binding var expandedSteps: Set<String>
    let onOpenToolReader: (TimelineToolCall) -> Void
    let onOpenSession: (String) -> Void

    var body: some View {
        // Rows capture these locals, never `self`: SwiftUI compares what every row's closures capture on each update, and
        // a captured view would bring the whole run with it (O(rows × steps) per streamed event in a long turn).
        let isTurnExpanded = isLive || durationSeconds == nil || expandedTurns.contains(turnID)
        let row = StepRowContext(
            isLive: isLive, activity: activity, betweenSteps: betweenSteps, expanded: expandedSteps,
            background: background,
            toggle: Self.toggler($expandedSteps, prepare: prepareToggle, reduceMotion: reduceMotion, reveal: reveal),
            openTool: onOpenToolReader, openSession: onOpenSession)
        let toggleTurn = Self.toggler(
            $expandedTurns, prepare: prepareToggle, reduceMotion: reduceMotion, reveal: reveal)
        let turnID = turnID
        let visible = isTurnExpanded ? blocks : blocks.filter(\.staysVisible)
        let firstID = blocks.first?.id
        let lastID = blocks.last?.id
        let flushTop = !showsDuration || isLive
        VStack(alignment: .leading, spacing: 0) {
            if showsDuration, !isLive, let duration = durationSeconds {
                StepRowButton(isExpanded: isTurnExpanded) {
                    toggleTurn(turnID)
                } label: {
                    Text(String(localized: "Worked for \(CoveCopy.duration(seconds: duration))"))
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }

            ForEach(visible) { block in
                TurnBlockView(
                    block: block, row: row,
                    topPadding: block.id == firstID && flushTop ? 0 : CoveTheme.Space.s2,
                    bottomPadding: block.id == lastID ? 0 : CoveTheme.Space.s2
                )
                // The steps “Worked for” folds away, here and in the turn's other runs.
                .stepReveal(block.staysVisible ? nil : turnID)
            }
        }
    }

    private static func toggler(
        _ set: Binding<Set<String>>, prepare: PrepareStepToggle, reduceMotion: Bool, reveal: StepReveal?
    ) -> (String) -> Void {
        { id in
            if let reveal {
                reveal.toggle(id, in: set, prepare: prepare, reduceMotion: reduceMotion)
                return
            }
            let closing = set.wrappedValue.contains(id)
            prepare.perform(closing)
            // motion: Tool row, thinking expanding / collapsing
            withAnimation(
                reduceMotion ? nil : .smooth(duration: closing ? CoveTheme.Motion.quick : CoveTheme.Motion.fast)
            ) {
                if closing { set.wrappedValue.remove(id) } else { set.wrappedValue.insert(id) }
            }
        }
    }
}

/// What a step row needs from its turn, passed by value so no row holds the run's other steps.
private struct StepRowContext {
    let isLive: Bool
    let activity: TurnActivity?
    let betweenSteps: String?
    let expanded: Set<String>
    let background: BackgroundModel?
    let toggle: (String) -> Void
    let openTool: (TimelineToolCall) -> Void
    let openSession: (String) -> Void
}

/// One block of a run: a standalone step, or a process group whose steps are built only while it is open.
private struct TurnBlockView: View {
    let block: TurnBlock
    let row: StepRowContext
    let topPadding: CGFloat
    let bottomPadding: CGFloat

    var body: some View {
        let row = self.row
        switch block {
        case .step(let step):
            TurnStepView(step: step, row: row, topPadding: topPadding, bottomPadding: bottomPadding)
        case .group(let group):
            let isOpen = row.expanded.contains(group.id)
            let isCurrent = row.isLive && group.isLast
            let toggle = row.toggle
            let id = group.id
            VStack(alignment: .leading, spacing: 0) {
                ProcessGroupRow(
                    summary: group.summary, isCurrent: isCurrent, activity: row.activity,
                    betweenSteps: row.betweenSteps, isExpanded: isOpen, onToggle: { toggle(id) })
                if isOpen {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(group.steps) { step in
                            TurnStepView(step: step, row: row, topPadding: 0, bottomPadding: 0)
                        }
                        // What the closed line would lead with between two steps is, opened, the list's last line
                        // (components §6).
                        if case .between(let word, _) = group.summary.line(
                            isCurrent: isCurrent, betweenSteps: row.betweenSteps, isOpen: false)
                        {
                            BetweenStepsLabel(word: word)
                                .font(CoveTheme.Typography.body)
                                .frame(minHeight: CoveTheme.Size.hit, alignment: .leading)
                        }
                    }
                    .padding(.leading, CoveTheme.Space.s2)
                    .stepReveal(id)
                    // motion: Tool row, thinking expanding / collapsing
                    .transition(.opacity)
                }
            }
        }
    }
}

/// One step on its own line: commentary, a creation, a tool call or thinking.
private struct TurnStepView: View {
    let step: TurnStep
    let row: StepRowContext
    let topPadding: CGFloat
    let bottomPadding: CGFloat

    var body: some View {
        let row = self.row
        switch step {
        case .commentary(_, let text, let streaming):
            if !text.isEmpty {
                ChatMarkdownView(markdown: text, streaming: streaming)
                    .padding(.top, topPadding)
                    .padding(.bottom, bottomPadding)
            }
        case .created(let created):
            let open = row.openSession
            let peerID = created.peer.id
            Button {
                open(peerID)
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "arrow.turn.down.right")
                    Text("Created \(created.peer.title)")
                        .foregroundStyle(CoveTheme.Colors.text)
                    Text(verbatim: "· \(created.agent) · \(created.device)")
                }
                .foregroundStyle(CoveTheme.Colors.text2)
                .font(CoveTheme.Typography.subheadline)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
        case .tool(let call):
            if let background = row.background, let id = call.backgroundID, let entry = background.work[id] {
                BackgroundRow(entry: entry, inList: false)
            } else {
                let toggle = row.toggle
                let openTool = row.openTool
                let id = call.id
                ToolStepRowView(
                    step: call, isExpanded: row.expanded.contains(id),
                    onToggle: { toggle(id) },
                    onOpenToolReader: { openTool(call) }, onOpenSession: row.openSession)
            }
        case .thinking(let id, let text, let isSummary, let durationMs, let streaming, let startedAtISO):
            let toggle = row.toggle
            ThinkingStepView(
                text: text,
                isSummary: isSummary,
                durationMs: durationMs,
                isStreaming: streaming,
                isRunning: row.isLive && durationMs == nil,
                startedAtISO: startedAtISO,
                isExpanded: row.expanded.contains(id),
                onToggle: { toggle(id) },
                revealID: id
            )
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
    let revealID: String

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
                // The label is built here so the button's closure holds only it, not this view's text.
                let label = ThinkingLabel(title: title, isRunning: isRunning, startedAtISO: startedAtISO)
                StepRowButton(isExpanded: isExpanded, action: onToggle) { label }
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
                    .stepReveal(revealID)
                    // motion: Tool row, thinking expanding / collapsing
                    .transition(.opacity)
            }
        }
    }

    private var title: String { CoveCopy.thinking(durationMs: durationMs, isRunning: isRunning) }
}

private struct ThinkingLabel: View {
    let title: String
    let isRunning: Bool
    let startedAtISO: String?

    var body: some View {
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
                RunTimer(sinceISO: since)
            }
        }
    }
}

/// A running step's elapsed time, ticking every second.
struct RunTimer: View {
    let sinceISO: String

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Text(TimeFormatter.runTimer(sinceISO: sinceISO, now: context.date))
                .font(CoveTheme.Typography.footnote)
                .monospacedDigit()
                .foregroundStyle(CoveTheme.Colors.text3)
        }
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
        // Closures below hold only these values, not `self` with the call's output.
        let label = ToolStepLabel(
            pluginLogo: model?.pluginLogo(of: step), icon: Self.icon(step.kind),
            title: model?.title(of: step) ?? step.title, isRunning: isRunning,
            failed: step.status == .failed,
            waiting: step.waitingForAnswer || step.status == .pending, startedAtISO: step.startedAtISO,
            added: step.addedCount, removed: step.removedCount, durationMs: step.durationMs)
        let openTool = onOpenToolReader
        let openSession = onOpenSession
        let itemID = step.id
        let loadDiff: ((TimelineDiff) async throws -> TimelineDiff)? = model.flatMap { model in
            guard model.canReadItemContent else { return nil }
            return { try await model.fullDiff($0, itemID: itemID) }
        }
        VStack(alignment: .leading, spacing: 0) {
            StepRowButton(isExpanded: isExpanded, action: onToggle) { label }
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
                            onOpenFullTool: openTool,
                            onOpenSession: openSession,
                            loadDiff: loadDiff
                        )
                    }
                }
                .padding(.leading, CoveTheme.Space.s2)
                .padding(.bottom, CoveTheme.Space.s1)
                .stepReveal(step.id)
                // motion: Tool row, thinking expanding / collapsing
                .transition(.opacity)
            }
        }
    }

    static func icon(_ kind: TimelineToolCall.Kind) -> String {
        switch kind {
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

extension EnvironmentValues {
    @Entry var pluginCoordinator: AppCoordinator? = nil
}

private struct ToolStepLabel: View {
    @Environment(\.pluginCoordinator) private var coordinator
    let pluginLogo: (domain: DomainModel, plugin: Plugin)?
    let icon: String
    let title: String
    let isRunning: Bool
    let failed: Bool
    let waiting: Bool
    let startedAtISO: String?
    let added: Int
    let removed: Int
    let durationMs: Int?

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Group {
                if let coordinator, let pluginLogo {
                    PluginIconView(
                        coordinator: coordinator, domain: pluginLogo.domain, icon: pluginLogo.plugin.icon,
                        size: CoveTheme.Size.pluginInline)
                } else {
                    Image(systemName: icon)
                }
            }
            .foregroundStyle(isRunning ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3)
            .frame(width: CoveTheme.Size.icon)
            .overlay(alignment: .bottomTrailing) {
                if failed { ToolStatusDot(dot: .error) }
            }
            .accessibilityHidden(true)
            if isRunning {
                Text(title)
                    .truncationMode(.middle)
                    .coveShimmer()
            } else {
                Text(title)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .truncationMode(.middle)
            }
            Spacer(minLength: CoveTheme.Space.tight)
            if waiting {
                Text("Waiting")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else if isRunning, let since = startedAtISO {
                RunTimer(sinceISO: since)
            } else if !failed && (added > 0 || removed > 0) {
                DiffCountsBadge(added: added, removed: removed)
            } else if let durationMs {
                Text(CoveCopy.toolDuration(ms: durationMs))
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
    }
}

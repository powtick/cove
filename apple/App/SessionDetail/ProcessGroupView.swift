import CoveKit
import SwiftUI

/// A process group's line (components §6 “Process group”). While the running turn is in it, the line leads with what
/// happens now (the running step, the step that just failed, or the thinking between two steps), then counts the
/// finished steps, which grow in place; otherwise it is only the counts.
struct ProcessGroupRow: View {
    let summary: ProcessSummary
    let isCurrent: Bool
    /// The running turn's activity, which names what the running step works on.
    let activity: TurnActivity?
    /// Set while the running turn sits between two steps: what the line leads with then (“Thinking”, “Interrupting”).
    let betweenSteps: String?
    let isExpanded: Bool
    let onToggle: () -> Void

    var body: some View {
        let lead = summary.current.flatMap { current in
            isCurrent && (current.isRunning || current.failure != nil) ? current : nil
        }
        let label = ProcessGroupLabel(
            current: lead, gap: isCurrent && lead == nil ? betweenSteps : nil, activity: activity,
            counts: CoveCopy.processCounts(lead == nil ? summary.all : summary.beforeCurrent))
        StepRowButton(isExpanded: isExpanded, action: onToggle) { label }
    }
}

private struct ProcessGroupLabel: View {
    let current: ProcessSummary.Current?
    let gap: String?
    let activity: TurnActivity?
    let counts: String

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            if let current {
                Image(systemName: current.kind.map(ToolStepRowView.icon) ?? "brain")
                    .foregroundStyle(current.isRunning ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3)
                    .frame(width: CoveTheme.Size.icon)
                    .accessibilityHidden(true)
                CurrentStepText(current: current, activity: activity)
                if current.isRunning, current.failure == nil, let since = current.startedAtISO {
                    RunTimer(sinceISO: since)
                }
                runningCounts
            } else if let gap {
                Image(systemName: "brain")
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(width: CoveTheme.Size.icon)
                    .accessibilityHidden(true)
                Text(verbatim: gap)
                    .coveShimmer()
                runningCounts
            } else {
                Text(verbatim: CoveCopy.sentenceCase(counts))
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
    }

    /// The counts keep their place; what happens now gives way to them.
    @ViewBuilder private var runningCounts: some View {
        if !counts.isEmpty {
            Text(verbatim: "· \(counts)")
                .foregroundStyle(CoveTheme.Colors.text3)
                .layoutPriority(1)
        }
    }
}

private struct CurrentStepText: View {
    let current: ProcessSummary.Current
    let activity: TurnActivity?

    var body: some View {
        if let failure = current.failure {
            Text(verbatim: CoveCopy.stepFailure(title: current.title, failure))
                .foregroundStyle(CoveTheme.Colors.err)
                .truncationMode(.tail)
        } else {
            // “Running bun test”, as the Working row words it (components §6 “Working”).
            let progress =
                current.kind == nil
                ? String(localized: "Thinking")
                : activity.flatMap { $0.id == current.id ? ToolLabels.progress($0) : nil } ?? current.title
            Text(verbatim: progress)
                .truncationMode(.middle)
                .coveShimmer()
        }
    }
}

extension CoveCopy {
    /// “Read 5 files, ran 2 commands, thought 3 times” in lower case: the caller capitalizes a line that starts with it.
    static func processCounts(_ tally: ProcessSummary.Tally) -> String {
        var parts = tally.counts.map { count in
            let n = count.count
            switch count.category {
            case .read: return n == 1 ? String(localized: "read 1 file") : String(localized: "read \(n) files")
            case .edit: return n == 1 ? String(localized: "edited 1 file") : String(localized: "edited \(n) files")
            case .run: return n == 1 ? String(localized: "ran 1 command") : String(localized: "ran \(n) commands")
            case .search: return n == 1 ? String(localized: "searched once") : String(localized: "searched \(n) times")
            case .fetch: return n == 1 ? String(localized: "opened 1 page") : String(localized: "opened \(n) pages")
            case .tool: return n == 1 ? String(localized: "used 1 tool") : String(localized: "used \(n) tools")
            }
        }
        let thoughts = tally.thoughts
        if thoughts > 0 {
            parts.append(
                thoughts == 1 ? String(localized: "thought once") : String(localized: "thought \(thoughts) times"))
        }
        return parts.joined(separator: String(localized: "process.group.sep"))
    }

    static func sentenceCase(_ text: String) -> String {
        text.prefix(1).uppercased() + text.dropFirst()
    }

    static func thinking(durationMs: Int?, isRunning: Bool) -> String {
        guard let durationMs else { return isRunning ? String(localized: "Thinking") : String(localized: "Thought") }
        return String(localized: "Thought for \(duration(seconds: Double(durationMs) / 1000))")
    }

    static func stepFailure(title: String, _ failure: ProcessSummary.Failure) -> String {
        switch failure {
        case .message(let reason): String(localized: "\(title) failed: \(reason)")
        case .exitCode(let code): String(localized: "\(title) failed: \(String(localized: "Exit code \(code)"))")
        case .unknown: String(localized: "\(title) failed")
        }
    }
}

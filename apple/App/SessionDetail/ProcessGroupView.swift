import CoveKit
import SwiftUI

/// A process group's line (components §6 “Process group”). While it holds the running turn's latest step it shows that
/// step, then what came before it; otherwise only the counts. A failed step's reason shows only while it is the latest.
struct ProcessGroupRow: View {
    let summary: ProcessSummary
    let isCurrent: Bool
    let isExpanded: Bool
    let onToggle: () -> Void

    var body: some View {
        let label = ProcessGroupLabel(
            current: isCurrent ? summary.current : nil,
            counts: CoveCopy.processCounts(isCurrent ? summary.beforeCurrent : summary.all))
        StepRowButton(isExpanded: isExpanded, action: onToggle) { label }
    }
}

private struct ProcessGroupLabel: View {
    let current: ProcessSummary.Current?
    let counts: String

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            if let current {
                Image(systemName: current.kind.map(ToolStepRowView.icon) ?? "brain")
                    .foregroundStyle(current.isRunning ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3)
                    .frame(width: CoveTheme.Size.icon)
                    .accessibilityHidden(true)
                CurrentStepText(current: current)
                    .layoutPriority(1)
                if current.isRunning, current.failure == nil, let since = current.startedAtISO {
                    RunTimer(sinceISO: since)
                }
                if !counts.isEmpty {
                    Text(verbatim: "· \(counts)")
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            } else {
                Text(verbatim: CoveCopy.sentenceCase(counts))
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
    }
}

private struct CurrentStepText: View {
    let current: ProcessSummary.Current

    var body: some View {
        let title =
            current.kind == nil
            ? CoveCopy.thinking(durationMs: current.durationMs, isRunning: current.isRunning) : current.title
        if let failure = current.failure {
            Text(verbatim: CoveCopy.stepFailure(title: title, failure))
                .foregroundStyle(CoveTheme.Colors.err)
                .truncationMode(.tail)
        } else if current.isRunning {
            Text(verbatim: title)
                .truncationMode(.middle)
                .coveShimmer()
        } else {
            Text(verbatim: title)
                .foregroundStyle(CoveTheme.Colors.text2)
                .truncationMode(.middle)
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

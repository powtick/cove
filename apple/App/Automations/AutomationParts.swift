import CoveKit
import SwiftUI

extension DynamicTypeSize {
    /// What stands in one line, each under the other at accessibility sizes.
    var line: AnyLayout {
        isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1))
    }
}

/// A time next to now; it reads again as the minutes pass.
struct NearTime: View {
    let date: Date

    var body: some View {
        TimelineView(.everyMinute) { Text(verbatim: AutomationText.near(date, now: $0.date)) }
    }
}

/// What a run came to: the running mark while it goes on, a failure in red, else what it said.
struct RunOutcome: View {
    let run: TaskRun
    let waiting: Bool
    var lines: Int?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.tight) {
            if run.state == .running { RowStatusMark(state: waiting ? .waiting : .running) }
            Text(verbatim: AutomationText.outcome(run, waiting: waiting))
                .foregroundStyle(tone)
                .lineLimit(lines)
        }
    }

    private var tone: Color {
        switch run.state {
        case .failed: CoveTheme.Colors.err
        case .skipped, .queued, .stopped: CoveTheme.Colors.text3
        default: CoveTheme.Colors.text
        }
    }
}

/// The last runs, oldest first, one bar each: a failure is red, one that never started is short, the rest are quiet.
/// After them the next run's place, filling up as its time comes (`design/modules.md` §2).
struct RunStrip: View {
    let runs: [TaskRun]
    let next: Date?

    private static let shown = 8

    var body: some View {
        let shown = Array(runs.filter { $0.state != .queued }.prefix(Self.shown).reversed())
        if let last = shown.last {
            HStack(alignment: .bottom, spacing: CoveTheme.Space.tight) {
                ForEach(shown, id: \.id) { run in
                    bar.fill(Self.tone(run.state))
                        .frame(
                            width: CoveTheme.Size.runBar,
                            height: run.state == .skipped
                                ? CoveTheme.Size.runBarHeight / 3 : CoveTheme.Size.runBarHeight)
                }
                if let next { TimelineView(.everyMinute) { coming(next, since: last.plannedAt.date, now: $0.date) } }
            }
            .accessibilityHidden(true)
        }
    }

    private var bar: RoundedRectangle { RoundedRectangle(cornerRadius: CoveTheme.Size.runBar / 2) }

    private static func tone(_ state: TaskRun.State) -> Color {
        switch state {
        case .running: CoveTheme.Colors.text
        case .failed: CoveTheme.Colors.err
        default: CoveTheme.Colors.lineStrong
        }
    }

    private func coming(_ next: Date, since last: Date?, now: Date) -> some View {
        let whole = last.map { next.timeIntervalSince($0) } ?? 0
        let waited = whole > 0 ? min(1, max(0, 1 - next.timeIntervalSince(now) / whole)) : 0
        return bar.strokeBorder(CoveTheme.Colors.lineStrong, lineWidth: CoveTheme.Size.stroke)
            .background(alignment: .bottom) {
                Rectangle().fill(CoveTheme.Colors.lineStrong)
                    .frame(height: CoveTheme.Size.runBarHeight * waited)
            }
            .clipShape(bar)
            .frame(width: CoveTheme.Size.runBar, height: CoveTheme.Size.runBarHeight)
    }
}

/// Every automation of the domain is paused: said once, over them, with the way back.
struct HeldRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel

    var body: some View {
        HStack {
            Label("All paused", systemImage: "pause")
                .foregroundStyle(CoveTheme.Colors.text)
            Spacer()
            Button("Resume") { Task { await coordinator.holdAutomations(in: domain.id, paused: false) } }
                .buttonStyle(.coveTintedWords)
                .disabled(!domain.isReachable)
        }
        .frame(minHeight: CoveTheme.Size.hit)
        .listRowInsets(.vertical, 0)
    }
}

/// Deleted cannot be undone: the system dialog says its runs go with it (states.md §6).
struct DeleteAutomation: ViewModifier {
    let coordinator: AppCoordinator
    @Binding var asked: ScopedTaskID?

    func body(content: Content) -> some View {
        let task = asked.flatMap(coordinator.automation)
        content.alert(
            Text("Delete automation “\(task?.name ?? "")”?"),
            isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } }), presenting: asked
        ) { id in
            Button("Delete", role: .destructive) { Task { await coordinator.deleteAutomation(id) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(task?.recentRuns.isEmpty == false ? "Its runs will be deleted too" : "This can’t be undone")
        }
    }
}

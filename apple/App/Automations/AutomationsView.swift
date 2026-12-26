import CoveKit
import SwiftUI

/// Automations (`design/modules.md` §2): each domain's under its name, one row each. While there is nothing yet,
/// examples to begin from.
struct AutomationsView: View {
    @Bindable var coordinator: AppCoordinator
    let onOpen: (ScopedTaskID) -> Void

    @State private var editor: AutomationEditorModel?
    @State private var holding: DomainModel?
    @State private var deleting: ScopedTaskID?

    var body: some View {
        let domains = coordinator.appStore.shownDomains.filter { $0.hasModule(.automations) }
        // With one domain on the page, what is done to a whole domain stands with the page's name.
        let only = domains.count == 1 ? domains.first : nil
        List {
            // The filter can leave only a domain whose hub has them off: nothing there.
            if !domains.isEmpty, domains.allSatisfy(\.automations.isEmpty) {
                let start = domains.first { $0.id == coordinator.appStore.selectedDomainID } ?? domains.first
                AutomationExamples(disabled: start?.isReachable != true) { example in
                    if let start { write(in: start, example) }
                }
            } else {
                ForEach(domains, id: \.id) { domain in
                    Section {
                        rows(domain)
                    } header: {
                        if only == nil { header(domain) }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Automations")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let only {
                ToolbarItemGroup(placement: .primaryAction) {
                    more(only)
                    add(only)
                }
            }
        }
        .sheet(item: $editor) { AutomationEditor(model: $0) }
        .modifier(DeleteAutomation(coordinator: coordinator, asked: $deleting))
        .alert(
            holdQuestion(only: only != nil),
            isPresented: Binding(get: { holding != nil }, set: { if !$0 { holding = nil } }), presenting: holding
        ) { domain in
            Button("Pause All") { Task { await coordinator.holdAutomations(in: domain.id, paused: true) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Nothing will run on time. Runs under way will finish")
        }
    }

    private func holdQuestion(only: Bool) -> Text {
        only
            ? Text("Pause all automations?")
            : Text("Pause all automations in “\(holding?.record.name ?? "")”?")
    }

    private func write(in domain: DomainModel, _ example: AutomationEditorModel.Example? = nil) {
        editor = AutomationEditorModel(coordinator: coordinator, domainID: domain.id, example: example)
    }

    private func header(_ domain: DomainModel) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: domain.record.name)
                .lineLimit(1)
            Spacer()
            more(domain)
            add(domain)
        }
        .textCase(nil)
    }

    @ViewBuilder private func more(_ domain: DomainModel) -> some View {
        if !domain.automations.isEmpty, !domain.holdsAutomations {
            Menu {
                Button("Pause All", systemImage: "pause") { holding = domain }
            } label: {
                Image(systemName: "ellipsis").coveIconFrame(CoveTheme.Size.hit)
            }
            .disabled(!domain.isReachable)
            .accessibilityLabel("More")
        }
    }

    private func add(_ domain: DomainModel) -> some View {
        Button {
            write(in: domain)
        } label: {
            Image(systemName: "plus").coveIconFrame(CoveTheme.Size.hit)
        }
        .disabled(!domain.isReachable)
        .accessibilityLabel("New Automation")
    }

    @ViewBuilder private func rows(_ domain: DomainModel) -> some View {
        if let failure = coordinator.holdFailure(in: domain.id) { FailureLine(failure: failure) }
        if domain.holdsAutomations { HeldRow(coordinator: coordinator, domain: domain) }
        ForEach(domain.automations, id: \.id) { task in
            let id = ScopedTaskID(domainID: domain.id, taskID: task.id)
            Button {
                onOpen(id)
            } label: {
                AutomationRow(domain: domain, task: task, failure: coordinator.automationFailure(id))
            }
            .buttonStyle(.coveListRow)
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button("Delete") { deleting = id }
                    .tint(CoveTheme.Colors.err)
                Button(task.paused ? "Resume" : "Pause") {
                    Task { await coordinator.setAutomation(id, paused: !task.paused) }
                }
            }
            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                Button("Run Now") { Task { await coordinator.runAutomation(id) } }
                    .tint(CoveTheme.Colors.accent)
            }
        }
    }
}

/// One automation: when, what, how its last run went and when that was, its last runs. The whole row opens its page.
private struct AutomationRow: View {
    let domain: DomainModel
    let task: CoveTask
    let failure: SessionFailure?

    @Environment(\.dynamicTypeSize) private var textSize

    private var held: Bool { task.paused || domain.holdsAutomations }
    private var next: Date? { held ? nil : task.nextAt?.date }
    private var lines: Int { textSize.isAccessibilitySize ? 2 : 1 }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1Half) {
            AgentMarkView(agentID: domain.automationAgent(task.action) ?? "")
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - $0.height / 6 }
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                    Text(verbatim: task.schedule.map { AutomationText.rule($0.rule, zone: $0.timezone) } ?? task.name)
                        .font(CoveTheme.Typography.bodyMedium)
                        .foregroundStyle(held ? CoveTheme.Colors.text2 : CoveTheme.Colors.text)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                    if !textSize.isAccessibilitySize { RunStrip(runs: task.recentRuns, next: next) }
                }
                Text(verbatim: task.name)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(lines)
                came
            }
            .font(CoveTheme.Typography.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, CoveTheme.Space.s1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// How it is going: what just could not be done, paused, or its last run, with how many wait behind it.
    @ViewBuilder private var came: some View {
        let run = task.shownRun
        if let failure {
            Text(verbatim: failure.sentence).foregroundStyle(CoveTheme.Colors.err)
        } else if task.paused, run?.state != .running {
            Text("Paused").foregroundStyle(CoveTheme.Colors.text2)
        } else if let run {
            let layout =
                textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1))
            layout {
                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                    if task.unseenFailure {
                        // The blank gives the dot the middle of the first line at every text size.
                        ZStack {
                            Text(verbatim: " ").accessibilityHidden(true)
                            StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                                .accessibilityHidden(false)
                        }
                    }
                    RunOutcome(run: run, waiting: domain.runWaits(run), lines: lines)
                }
                if task.queued > 0 {
                    Text("\(task.queued) queued").fixedSize()
                } else if run.state != .running, let at = run.plannedAt.date {
                    NearTime(date: at).fixedSize()
                }
            }
            .foregroundStyle(CoveTheme.Colors.text3)
        } else if let next {
            NextTime(date: next).foregroundStyle(CoveTheme.Colors.text3)
        }
    }
}

private struct NextTime: View {
    let date: Date

    var body: some View {
        TimelineView(.everyMinute) { Text("Next \(AutomationText.near(date, now: $0.date))") }
    }
}

/// Something to begin from: the ordinary dialog opens with it filled in.
private struct AutomationExamples: View {
    let disabled: Bool
    let start: (AutomationEditorModel.Example?) -> Void

    var body: some View {
        Section("Examples") {
            ForEach(Self.all) { example in
                Button {
                    start(example)
                } label: {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Text(verbatim: example.name)
                            .font(CoveTheme.Typography.bodyMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                        Text(verbatim: AutomationText.shortRule(example.rule))
                        Text(verbatim: example.prompt)
                            .lineLimit(2)
                    }
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, CoveTheme.Space.s1)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.coveListRow)
            }
        }
        .disabled(disabled)
        Section {
            Button("Start from Scratch", systemImage: "plus") { start(nil) }
                .foregroundStyle(CoveTheme.Colors.text)
        }
        .disabled(disabled)
    }

    private static var all: [AutomationEditorModel.Example] {
        [
            .init(
                name: String(localized: "Morning brief"), rule: .weekdays(time: "09:00"),
                prompt: String(
                    localized:
                        "Look at yesterday’s merged changes and the unfinished branches, and list the three things to do first today."
                )),
            .init(
                name: String(localized: "Dependency check"), rule: .weekly(.init(days: [1], time: "09:00")),
                prompt: String(
                    localized:
                        "Bump dependencies to their latest minor versions and commit if the tests pass. List major versions and ask me."
                )),
            .init(
                name: String(localized: "Nightly tests"), rule: .daily(time: "02:00"),
                prompt: String(
                    localized:
                        "Run all the tests. Find out why any of them fail, fix what you can and write up the rest."
                )),
            .init(
                name: String(localized: "Changelog draft"), rule: .weekly(.init(days: [5], time: "17:00")),
                prompt: String(
                    localized:
                        "Turn the pull requests merged this week into a changelog for users, breaking changes first.")),
            .init(
                name: String(localized: "Docs link check"), rule: .weekly(.init(days: [0], time: "10:00")),
                prompt: String(
                    localized:
                        "Check the links and code samples in the docs. Fix the broken ones and list what you can’t fix."
                )),
            .init(
                name: String(localized: "Clean up worktrees"), rule: .weekly(.init(days: [0], time: "20:00")),
                prompt: String(
                    localized: "Find merged worktrees nobody touched for a week, and delete them once I agree.")),
        ]
    }
}

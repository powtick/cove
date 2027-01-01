import CoveKit
import SwiftUI

/// Automations (`design/modules.md` §2): each domain's under its name, one row each.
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
        let none = domains.allSatisfy(\.automations.isEmpty)
        List {
            ForEach(domains, id: \.id) { domain in
                Section {
                    rows(domain)
                    if none { Text("No automations yet").foregroundStyle(CoveTheme.Colors.text3) }
                } header: {
                    if only == nil { header(domain) }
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
            editor = AutomationEditorModel(coordinator: coordinator, domainID: domain.id)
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
                AutomationRow(
                    coordinator: coordinator, domain: domain, task: task, failure: coordinator.automationFailure(id))
            }
            .buttonStyle(.coveLabelRow)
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
    let coordinator: AppCoordinator
    let domain: DomainModel
    let task: CoveTask
    let failure: SessionFailure?

    @Environment(\.dynamicTypeSize) private var textSize

    private var held: Bool { task.paused || domain.holdsAutomations }
    private var next: Date? { held || task.event != nil ? nil : task.nextAt?.date }
    private var lines: Int { textSize.isAccessibilitySize ? 2 : 1 }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1Half) {
            AgentMarkView(agentID: domain.automationAgent(task.action) ?? "")
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - $0.height / 6 }
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                    Group {
                        if let event = task.event {
                            AutomationEventTitle(coordinator: coordinator, domain: domain, event: event)
                        } else {
                            Text(
                                verbatim: task.schedule.map { AutomationText.rule($0.rule, zone: $0.timezone) }
                                    ?? task.name)
                        }
                    }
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
            textSize.line {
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

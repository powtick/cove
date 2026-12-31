import CoveKit
import SwiftUI

/// One automation (`design/modules.md` §2): when it runs and what it does, each part opening the dialog, then every
/// time it ran.
struct AutomationPage: View {
    @Bindable var coordinator: AppCoordinator
    let id: ScopedTaskID
    let onOpenSession: (ScopedSessionID) -> Void
    let onOpen: (ScopedTaskID) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var editor: AutomationEditorModel?
    @State private var deleting: ScopedTaskID?
    @State private var read: AppCoordinator.AutomationRunPage?
    @State private var times: [Date] = []

    var body: some View {
        let domain = coordinator.appStore.domain(id: id.domainID)
        let task = coordinator.automation(id)
        List {
            if let domain, let task {
                if let failure = coordinator.automationFailure(id) { FailureLine(failure: failure) }
                if domain.holdsAutomations { Section { HeldRow(coordinator: coordinator, domain: domain) } }
                Section("Trigger") {
                    part { when(task, domain: domain, held: domain.holdsAutomations) }
                }
                .disabled(!domain.isReachable)
                Section("Action") {
                    part { AutomationAction(domain: domain, task: task) }
                }
                .disabled(!domain.isReachable)
                runs(task, in: domain)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(task?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let domain, let task { toolbar(task, reachable: domain.isReachable) } }
        .safeAreaInset(edge: .bottom, alignment: .trailing) {
            if let domain, task != nil {
                FloatingCapsuleButton(title: "Run Now", systemImage: "play") {
                    Task { await coordinator.runAutomation(id) }
                }
                .disabled(!domain.isReachable)
                .opacity(domain.isReachable ? 1 : CoveTheme.Opacity.disabled)
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.s1)
            }
        }
        .sheet(item: $editor) { AutomationEditor(model: $0) }
        .modifier(DeleteAutomation(coordinator: coordinator, asked: $deleting))
        .onChange(of: task == nil) { _, gone in
            // Deleted here or elsewhere.
            if gone { dismiss() }
        }
        .task(id: Reading(runs: task?.recentRuns, queued: task?.queued, reachable: domain?.isReachable == true)) {
            await readRuns()
        }
        .task(id: Asking(schedule: task?.schedule, next: task?.nextAt?.date, reachable: domain?.isReachable == true)) {
            await readTimes(task)
        }
        .task(id: task?.unseenFailure == true && scenePhase == .active) {
            // On screen is seen: the red dot for this failure goes out (modules §1).
            if scenePhase == .active { await coordinator.seeAutomation(id) }
        }
    }

    private struct Reading: Equatable {
        let runs: [TaskRun]?
        let queued: Int?
        let reachable: Bool
    }

    private struct Asking: Equatable {
        let schedule: TaskTrigger.Schedule?
        let next: Date?
        let reachable: Bool
    }

    /// The first page again as its runs change; the older ones read before stay behind it. The automation's own latest
    /// runs stand in when it can't be read.
    private func readRuns() async {
        guard let first = try? await coordinator.automationRuns(id), !Task.isCancelled else { return }
        read = read?.refreshed(by: first) ?? first
    }

    private func readOlder(_ after: String) async {
        guard let more = try? await coordinator.automationRuns(id, after: after), read?.next == after else { return }
        read?.runs += more.runs
        read?.next = more.next
    }

    private func readTimes(_ task: CoveTask?) async {
        guard let schedule = task?.schedule,
            let next = try? await coordinator.nextRuns(of: schedule.rule, zone: schedule.timezone, in: id.domainID),
            !Task.isCancelled
        else { return }
        times = next
    }

    // MARK: Parts

    private func edit() {
        guard let task = coordinator.automation(id) else { return }
        editor = AutomationEditorModel(coordinator: coordinator, domainID: id.domainID, original: task)
    }

    private func part(@ViewBuilder _ content: () -> some View) -> some View {
        Button(action: edit) {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .foregroundStyle(CoveTheme.Colors.text)
    }

    private func when(_ task: CoveTask, domain: DomainModel, held: Bool) -> some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            if let event = task.event {
                AutomationEventTitle(coordinator: coordinator, domain: domain, event: event)
            } else if let schedule = task.schedule {
                Text(verbatim: AutomationText.rule(schedule.rule, zone: schedule.timezone))
            }
            Group {
                if task.paused {
                    Text("Paused")
                } else if task.event == nil, !held, !times.isEmpty {
                    textSize.line {
                        Text("Next runs").fixedSize()
                        TimelineView(.everyMinute) { context in
                            Text(
                                verbatim: times.map { AutomationText.near($0, now: context.date) }
                                    .joined(separator: textSize.isAccessibilitySize ? "\n" : " · "))
                        }
                    }
                }
                if task.maxRunning > 1 { Text("Up to \(task.maxRunning) at once") }
                if task.whenFull == .skip { Text("Skips while one is running") }
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    @ViewBuilder private func runs(_ task: CoveTask, in domain: DomainModel) -> some View {
        let runs = read?.runs ?? task.recentRuns
        Section("Runs") {
            if runs.isEmpty {
                Text("Not run yet").foregroundStyle(CoveTheme.Colors.text3)
            }
            ForEach(runs, id: \.id) { run in
                HStack(spacing: CoveTheme.Space.s1) {
                    if let session = run.session {
                        Button {
                            onOpenSession(ScopedSessionID(domainID: domain.id, sessionID: session))
                        } label: {
                            RunRow(run: run, waiting: domain.runWaits(run), opens: run.state != .queued)
                        }
                        .buttonStyle(.coveLabelRow)
                    } else {
                        RunRow(run: run, waiting: false, opens: false)
                    }
                    if run.state == .queued {
                        CancelRun { Task { await coordinator.cancelRun(run.id, of: id) } }
                            .disabled(!domain.isReachable)
                    }
                }
            }
            if let next = read?.next {
                Button("Load more") { Task { await readOlder(next) } }
                    .buttonStyle(.coveLabelRow)
                    .foregroundStyle(CoveTheme.Colors.text2)
            }
        }
    }

    @ToolbarContentBuilder
    private func toolbar(_ task: CoveTask, reachable: Bool) -> some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                Button("Edit", systemImage: "pencil", action: edit)
                Button(task.paused ? "Resume" : "Pause", systemImage: task.paused ? "play.circle" : "pause") {
                    Task { await coordinator.setAutomation(id, paused: !task.paused) }
                }
                Button("Duplicate", systemImage: "square.on.square") {
                    Task { if let copy = await coordinator.duplicateAutomation(id) { onOpen(copy) } }
                }
                Divider()
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = id }
            } label: {
                Image(systemName: "ellipsis")
            }
            .disabled(!reachable)
            .accessibilityLabel("More")
        }
    }
}

/// What it does: the agent and its folder, or the session it writes to, in red once that is gone; what a session
/// starts with; the message and its files.
private struct AutomationAction: View {
    let domain: DomainModel
    let task: CoveTask

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            switch task.action {
            case .create(let action):
                let place = domain.automationPlace(action)
                who(agent: action.agent, text: place ?? String(localized: "The folder is gone"), gone: place == nil)
                let settings =
                    (task.sameSession == true ? [String(localized: "The same session")] : [])
                    + (action.newWorktree ? [String(localized: "Own worktree")] : [])
                    + domain.automationSettings(action)
                if !settings.isEmpty {
                    Text(verbatim: settings.joined(separator: " · "))
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
                message(
                    action.prompt, files: action.attachments.map { $0.name ?? $0.ref },
                    command: action.agent == AutomationText.terminalAgent)
            case .send(let action):
                let name =
                    action.topic.flatMap { domain.topics[$0]?.name }
                    ?? (action.topic == nil ? domain.sessionName(action.session) ?? action.session : nil)
                who(
                    agent: domain.automationAgent(.send(action)),
                    text: name.map { String(localized: "To “\($0)”") }
                        ?? String(localized: "The topic was dissolved"),
                    gone: name == nil)
                message(action.prompt, files: action.attachments.map { $0.name ?? $0.ref }, command: false)
            case .unknown:
                EmptyView()
            }
            Group {
                if task.closeSession == true { Text("Closes the session after a success") }
                if task.report == false { Text("Keeps the result out of the inbox") }
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    private func who(agent: String?, text: String, gone: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
            if let agent {
                AgentMarkView(agentID: agent)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - $0.height / 6 }
            }
            Text(verbatim: text)
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(gone ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
        }
    }

    @ViewBuilder private func message(_ text: String, files: [String], command: Bool) -> some View {
        Text(verbatim: text)
            .font(command ? CoveTheme.Typography.code : CoveTheme.Typography.body)
        ForEach(Array(files.enumerated()), id: \.offset) { _, name in
            Label {
                Text(verbatim: name).lineLimit(1).truncationMode(.middle)
            } icon: {
                Image(systemName: "paperclip")
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
        }
    }
}

/// One run: when, how long it took and what came of it.
private struct RunRow: View {
    let run: TaskRun
    let waiting: Bool
    let opens: Bool
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                textSize.line {
                    if let at = run.plannedAt.date { NearTime(date: at) }
                    if run.trigger == .manual { Text("Manual").foregroundStyle(CoveTheme.Colors.text3) }
                    if let took { Text(verbatim: took).foregroundStyle(CoveTheme.Colors.text3) }
                }
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
                if let event = run.event { Text(verbatim: event.title).lineLimit(2) }
                RunOutcome(run: run, waiting: waiting)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Image(systemName: "chevron.right")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }

    private var took: String? {
        guard let start = run.startedAt?.date, let end = run.finishedAt?.date else { return nil }
        return CoveCopy.duration(seconds: end.timeIntervalSince(start))
    }
}

private struct CancelRun: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .foregroundStyle(CoveTheme.Colors.text2)
                .coveIconFrame(CoveTheme.Size.hit)
        }
        .buttonStyle(.coveCircle)
        .accessibilityLabel("Remove from Queue")
    }
}

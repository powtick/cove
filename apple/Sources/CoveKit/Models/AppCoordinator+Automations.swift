import Foundation

public struct ScopedTaskID: Hashable, Sendable {
    public let domainID: String
    public let taskID: String

    public init(domainID: String, taskID: String) {
        self.domainID = domainID
        self.taskID = taskID
    }
}

/// What the Automations page asks of a hub (`docs/architecture/api.md` §3.7). The subscribed tasks are authoritative:
/// a write only answers whether it went through, and what refused it is said on the automation's own row or page.
extension AppCoordinator {
    /// Whether any joined domain has an unseen failed scheduled task run (`design/modules.md` §1).
    public var hasFailedScheduledTask: Bool {
        appStore.domains.contains { $0.isReachable && !$0.isUnavailable && $0.hasTaskFailure }
    }

    public func automation(_ id: ScopedTaskID) -> CoveTask? {
        appStore.domain(id: id.domainID)?.tasks[id.taskID]
    }

    public func runAutomation(_ id: ScopedTaskID) async {
        await change(id) { client in
            _ = try await client.call(CoveOps.taskRun, .init(requestID: UUIDv7.generate(), task: id.taskID))
        }
    }

    public func setAutomation(_ id: ScopedTaskID, paused: Bool) async {
        await change(id) { client in
            if paused {
                _ = try await client.call(CoveOps.taskPause, .init(task: id.taskID))
            } else {
                _ = try await client.call(CoveOps.taskResume, .init(task: id.taskID))
            }
        }
    }

    /// Takes a queued run out of the queue.
    public func cancelRun(_ run: String, of id: ScopedTaskID) async {
        await change(id) { client in _ = try await client.call(CoveOps.taskCancelRun, .init(run: run)) }
    }

    /// Copies it, paused. Returns the copy.
    public func duplicateAutomation(_ id: ScopedTaskID) async -> ScopedTaskID? {
        var copy: ScopedTaskID?
        await change(id) { client in
            let result = try await client.call(
                CoveOps.taskDuplicate, .init(requestID: UUIDv7.generate(), task: id.taskID))
            copy = ScopedTaskID(domainID: id.domainID, taskID: result.task.id)
        }
        return copy
    }

    /// Whether it is gone.
    @discardableResult
    public func deleteAutomation(_ id: ScopedTaskID) async -> Bool {
        await change(id) { client in _ = try await client.call(CoveOps.taskDelete, .init(task: id.taskID)) }
    }

    /// Its latest failure has been looked at. Only a mark: when it can't be told now, the next look tells it.
    public func seeAutomation(_ id: ScopedTaskID) async {
        guard automation(id)?.unseenFailure == true else { return }
        _ = try? await client(for: id.domainID)?.call(CoveOps.taskMarkSeen, .init(task: id.taskID))
    }

    /// Pauses every automation of a domain, or lets them go on, each with its own pause as it was.
    public func holdAutomations(in domainID: String, paused: Bool) async {
        automationFailures[domainID] = nil
        do {
            guard let runtime = runtimes[domainID] else { throw CoveCallError.notConnected }
            guard let current = runtime.model.domainInfo?.settings.automations else {
                throw CoveCallError.notConnected
            }
            let result = try await runtime.client.call(
                CoveOps.domainUpdateSettings,
                .automations(.init(value: AutomationsSettings(paused: paused), version: current.version)))
            runtime.model.replaceDomain(result.domain, cursor: nil)
        } catch {
            automationFailures[domainID] = SessionFailure.automation(.changeAutomation, error)
        }
    }

    public struct AutomationRunPage: Equatable, Sendable {
        public var runs: [TaskRun]
        public var next: String?
    }

    public func automationRuns(_ id: ScopedTaskID, after: String? = nil) async throws -> AutomationRunPage {
        guard let client = client(for: id.domainID) else { throw CoveCallError.notConnected }
        let page = try await client.call(CoveOps.taskRuns, .init(task: id.taskID, after: after))
        return AutomationRunPage(runs: page.items, next: page.next)
    }

    /// The next times of a rule, which the hub computes; none when the rule means nothing or its time is over.
    public func nextRuns(of rule: Rule, zone: String, in domainID: String) async throws -> [Date] {
        guard let client = client(for: domainID) else { throw CoveCallError.notConnected }
        do {
            return try await client.call(CoveOps.taskPreview, .init(rule: rule, timezone: zone)).next
                .compactMap(\.date)
        } catch CoveCallError.rpc(let error) where error.matches(.invalidRule) {
            return []
        }
    }

    /// What the last thing asked of it failed at.
    public func automationFailure(_ id: ScopedTaskID) -> SessionFailure? { automationFailures[id.failureKey] }

    /// What pausing or resuming a whole domain failed at.
    public func holdFailure(in domainID: String) -> SessionFailure? { automationFailures[domainID] }

    @discardableResult
    private func change(_ id: ScopedTaskID, _ write: (DomainClient) async throws -> Void) async -> Bool {
        automationFailures[id.failureKey] = nil
        do {
            guard let client = client(for: id.domainID) else { throw CoveCallError.notConnected }
            try await write(client)
            return true
        } catch {
            automationFailures[id.failureKey] = SessionFailure.automation(.changeAutomation, error)
            return false
        }
    }
}

extension ScopedTaskID {
    fileprivate var failureKey: String { "\(domainID)::\(taskID)" }
}

extension AppCoordinator.AutomationRunPage {
    /// A newer first page over what was read: the older runs read before stay behind it.
    public func refreshed(by first: Self) -> Self {
        guard first.next != nil, let last = first.runs.last?.id, let at = runs.firstIndex(where: { $0.id == last })
        else { return first }
        return Self(runs: first.runs + runs[(at + 1)...], next: next)
    }
}

extension DomainModel {
    /// Every automation of the domain, oldest first.
    public var automations: [CoveTask] {
        tasks.values.sorted { ($0.createdAt.rawValue, $0.id) < ($1.createdAt.rawValue, $1.id) }
    }

    /// Every automation is paused together, each keeping its own pause.
    public var holdsAutomations: Bool { domainInfo?.settings.automations?.value.paused == true }

    /// The agent that does it: what it starts, or the one in the session it writes to.
    public func automationAgent(_ action: TaskAction) -> String? {
        switch action {
        case .create(let action): action.agent
        case .send(let action): sessions[action.session]?.summary.agent.id
        case .unknown: nil
        }
    }

    /// A session's name, as the list has it; nil once the session is closed.
    public func sessionName(_ id: String) -> String? {
        guard let summary = sessions[id].flatMap({ $0.archivedAt == nil ? $0.summary : nil }) else { return nil }
        let title = summary.title ?? ""
        return title.isEmpty ? AgentDisplay.name(for: summary.agent.id) : title
    }

    /// The session of a run under way needs an answer.
    public func runWaits(_ run: TaskRun) -> Bool {
        guard run.state == .running, let session = run.session.flatMap({ sessions[$0] }) else { return false }
        return SessionStatusRules.dotState(for: session, domainReachable: true, deviceOnline: true) == .waiting
    }

    /// What its sessions start with, as the device names it: the model and its effort, then the permission mode and
    /// any other setting.
    public func automationSettings(_ action: TaskAction.Create) -> [String] {
        let agent = NewSessionWorld(domain: self).device(action.device)?.agents.first { $0.id == action.agent }
        let config = ComposerConfig(launch: agent?.launchConfig ?? [], selections: action.config)
        let model = action.config["model"].map {
            config.modelLabel(for: ModelSelection(service: action.service, model: $0, effort: action.config["effort"]))
        }
        let others = ([config.mode].compactMap(\.self) + config.others).filter { action.config[$0.id] != nil }
        return [model].compactMap(\.self) + others.map(\.currentLabel)
    }

    /// Where an automation works, in a line: “Mac mini / harbor”, with the branch of a checkout that isn't the main
    /// one; nil once that folder is gone.
    public func automationPlace(_ action: TaskAction.Create) -> String? {
        guard let workspace = workspaces[action.workspace], workspace.homeTopic == nil,
            workspace.device == action.device
        else { return nil }
        let project = NewSessionProject(workspace: workspace)
        var place = "\(devices[action.device]?.name ?? "") / \(project.name)"
        guard let worktree = action.worktree else { return place }
        guard let checkout = project.checkout(id: worktree) else { return nil }
        if !checkout.isMain { place += " · \(checkout.displayBranch)" }
        return place
    }
}

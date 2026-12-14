import AgentBridgeKit
import Foundation

/// The same input for a snapshot from the hub or a decoded preview.
public struct BackgroundSnapshot: Decodable, Sendable {
    public struct Event: Decodable, Sendable {
        public var at: Timestamp
        public var text: String
    }
    public let session: String
    public let title: String
    public var now: Timestamp
    public var goal: String?
    public var capabilities: Capabilities
    public var state: SessionState
    public var turns: [Turn]
    public var items: [Item]
    public var interactions: [Interaction]
    public var tails: [String: String]
    public var events: [String: [Event]]
}

public struct BackgroundEntry: Identifiable, Hashable, Sendable {
    public enum Group: CaseIterable, Hashable, Sendable { case agent, task, monitor, schedule }
    public enum Dot: Int, Comparable, Sendable {
        case running, error, waiting
        public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
    }
    public let id: String
    public let group: Group
    public let agent: SubagentInfo?
    public let task: BackgroundTask?
    public let indexed: Bool
    public let active: Bool
    /// A tool revision can advance without changing the last line of its output.
    fileprivate var contentVersion: Int?
    public fileprivate(set) var dot: Dot?
    public fileprivate(set) var request: Interaction?

    public var parent: String? { agent?.parent ?? task?.parent }
    public var status: String? { agent?.status?.rawValue ?? task?.status?.rawValue }
    public var startedAt: Timestamp? { agent?.startedAt ?? task?.startedAt }
    public var endedAt: Timestamp? { agent?.endedAt ?? task?.endedAt }
    public var durationMs: Int? { agent?.durationMs ?? task?.durationMs }
    public var failed: Bool { status == "failed" || (status != "cancelled" && (task?.exitCode ?? 0) != 0) }
    public var name: String {
        if let agent { return [agent.name, agent.type].compactMap { $0 }.first { !$0.isEmpty } ?? "" }
        let fallback = group == .schedule ? task?.prompt?.components(separatedBy: "\n").first : task?.command
        return [task?.label, task?.description, fallback].compactMap { $0 }.first { !$0.isEmpty } ?? ""
    }
    var root: Bool { parent == nil && (agent?.depth ?? 1) == 1 }

    private var initialDot: Dot? {
        if failed { return .error }
        return status == "running" ? .running : nil
    }

    init(agent: SubagentInfo, indexed: Bool, tracked: BackgroundTask? = nil, ended: Bool = false) {
        var agent = agent
        let trackedActive = !ended && (tracked.map(Self.active) ?? true)
        if let tracked {
            agent.name = agent.name ?? tracked.label
            agent.startedAt = agent.startedAt ?? tracked.startedAt
            agent.endedAt = agent.endedAt ?? tracked.endedAt
            agent.durationMs = agent.durationMs ?? tracked.durationMs
            agent.parent = agent.parent ?? tracked.parent
            if agent.status == nil || !trackedActive {
                agent.status = tracked.status.map { .init(rawValue: $0.rawValue) }
            }
        }
        active = (indexed || tracked != nil) && trackedActive && Self.active(agent)
        if active && tracked != nil && agent.status == nil { agent.status = .running }
        id = agent.id
        group = .agent
        self.agent = agent
        task = tracked
        self.indexed = indexed
        dot = initialDot
    }

    init(task: BackgroundTask, ended: Bool) {
        var task = task
        active = !ended && Self.active(task)
        if active && task.status == nil { task.status = .running }
        id = task.id
        group = task.kind == .monitor ? .monitor : task.kind == .schedule ? .schedule : .task
        self.task = task
        agent = nil
        indexed = true
        dot = initialDot
    }

    static func active(_ agent: SubagentInfo) -> Bool {
        agent.endedAt == nil && agent.status != .completed && agent.status != .cancelled && agent.status != .failed
    }

    static func active(_ task: BackgroundTask) -> Bool {
        task.endedAt == nil && task.status != .completed && task.status != .cancelled && task.status != .failed
            && (task.exitCode ?? 0) == 0
    }
}

/// Keep the full index for cards, wake lines and open details. Only live roots become rows.
struct BackgroundIndex: Sendable {
    var entries: [String: BackgroundEntry] = [:]
    var launches: [String: Item] = [:]
    var calls: [String: String] = [:]
    var sections: [SessionBackground.Section] = []

    init(_ snapshot: BackgroundSnapshot) {
        for item in snapshot.items {
            guard case .toolCall(let call) = item.body, let agent = call.subagent else { continue }
            launches[agent.id] = item
            calls[item.id] = agent.id
            entries[agent.id] = .init(agent: agent, indexed: false)
        }
        var order: [String] = []
        for agent in snapshot.state.subagents ?? [] {
            entries[agent.id] = .init(agent: agent, indexed: true)
            order.append(agent.id)
        }
        let bg = snapshot.state.background
        for (tasks, ended) in [(bg?.tasks, false), (bg?.ended, true)] {
            for task in tasks ?? [] {
                if let call = task.toolCall { calls[call] = task.id }
                let existing = entries[task.id]
                if existing?.indexed != true && existing?.task == nil { order.append(task.id) }
                if task.kind == .subagent {
                    entries[task.id] = .init(
                        agent: existing?.agent ?? .init(id: task.id), indexed: existing?.indexed == true,
                        tracked: task, ended: ended)
                } else {
                    entries[task.id] = .init(task: task, ended: ended)
                }
            }
        }
        for item in snapshot.items {
            if let id = calls[item.id], entries[id]?.group == .task {
                entries[id]?.contentVersion = item.rev
            } else if case .backgroundEvent(let event) = item.body, let id = event.task,
                entries[id]?.group == .monitor
            {
                entries[id]?.contentVersion = item.pos
            }
        }
        for id in order {
            guard let entry = entries[id], let dot = entry.dot else { continue }
            for parent in ancestors(entry.parent) {
                if let current = entries[parent]?.dot, current >= dot { continue }
                entries[parent]?.dot = dot
            }
        }
        if let request = snapshot.interactions.first(where: { $0.state.isOpen }) {
            for id in ancestors(request.subagent?.id) {
                entries[id]?.dot = .waiting
                entries[id]?.request = request
            }
        }
        let roots = order.compactMap { entries[$0] }.filter { $0.root && $0.active }
        for group in BackgroundEntry.Group.allCases {
            let rows = roots.filter { $0.group == group }.sorted { a, b in
                if (a.request != nil) != (b.request != nil) { return a.request != nil }
                return (a.startedAt?.milliseconds ?? 0) > (b.startedAt?.milliseconds ?? 0)
            }
            if !rows.isEmpty { sections.append(.init(group: group, entries: rows)) }
        }
    }

    private func ancestors(_ id: String?) -> [String] {
        var next = id
        var visited = Set<String>()
        while let current = next, let e = entries[current], visited.insert(current).inserted { next = e.parent }
        return Array(visited)
    }
}

/// Mutations produce one typed ABP request or no request. Only an authoritative state change ends a task.
public struct SessionBackground: Sendable {
    public struct Section: Sendable {
        public let group: BackgroundEntry.Group
        public let entries: [BackgroundEntry]
    }
    public struct Message: Identifiable, Sendable {
        public enum State: Hashable, Sendable {
            case queued, delivered
            case failed(SessionFailure)
        }
        public let id: String
        public let agent: String
        public let text: String
        public fileprivate(set) var state: State
        public fileprivate(set) var canRetry = false
        public var failure: SessionFailure? {
            guard case .failed(let failure) = state else { return nil }
            return failure
        }
    }
    public struct Notice: Hashable, Sendable {
        public enum Kind: Hashable, Sendable { case error, request }
        public let kind: Kind
        public let item: String?
        let occurrence: String
    }

    public internal(set) var snapshot: BackgroundSnapshot
    public private(set) var messages: [Message] = []
    private var seen: Set<Notice> = []
    private struct Answer: Hashable, Sendable {
        let id: String
        let occurrence: String
        init(_ request: Interaction) {
            id = request.id
            occurrence = request.occurrence
        }
    }
    private var answered: Set<Answer> = []
    private var answers = InteractionAnswerState.ready
    public var isResponding: Bool { answers.isSubmitting }
    public var answerFailure: SessionFailure? { answers.answerFailure }
    private var stopping: [String: String] = [:]
    private var batchKey: String?
    private var batch: Set<String> = []
    private var errors: [String?: SessionFailure] = [:]
    var streams: [String: StreamedText] = [:]
    var creationsByItem: [String: [SessionCreation]] = [:]
    private(set) var index: BackgroundIndex
    public var count: Int { sections.reduce(0) { $0 + $1.entries.count } }
    public var sections: [Section] { index.sections }
    public subscript(id: String) -> BackgroundEntry? { index.entries[id] }
    public var waiting: Bool { sections.contains { $0.entries.contains { $0.request != nil } } }
    public var pending: Interaction? { snapshot.interactions.first { $0.state.isOpen } }
    public var card: PendingInteractionCard? {
        guard let pending else { return nil }
        let plan = SessionProjector.latestPlanText(for: pending, in: snapshot.items, index: index)
        return SessionProjector.projectCard(pending, worktreePath: nil, fallbackPlan: plan)
    }

    public init(snapshot: BackgroundSnapshot) {
        self.snapshot = snapshot
        index = BackgroundIndex(snapshot)
        seen = Set(notices)
    }

    public func cardOwner(visibleAgent: String?) -> String? {
        guard let visibleAgent, self[visibleAgent]?.request != nil else { return nil }
        return visibleAgent
    }

    private var notices: [Notice] {
        var values = index.entries.values.filter(\.failed).map {
            Notice(kind: .error, item: $0.id, occurrence: $0.startedAt?.rawValue ?? $0.id)
        }
        if let r = pending {
            values.append(Notice(kind: .request, item: r.subagent?.id, occurrence: r.occurrence))
        }
        return values
    }

    @discardableResult
    public mutating func apply(_ update: BackgroundSnapshot) -> [Notice] {
        guard update.session == snapshot.session else { return [] }
        var next = update
        if var bg = update.state.background, bg.incomplete == true {
            let known = Set(((bg.tasks ?? []) + (bg.ended ?? [])).map(\.id))
            let retained = (snapshot.state.background?.tasks ?? []).filter { !known.contains($0.id) }
            bg.tasks = (bg.tasks ?? []) + retained
            next.state.background = bg
        }
        next.interactions.removeAll { $0.state.isOpen && answered.contains(Answer($0)) }
        let previousItems = snapshot.items
        snapshot = next
        index = BackgroundIndex(next)
        answers.reconcile(card)
        stopping = stopping.filter { index.entries[$0.key]?.active == true }
        batch = batch.filter { index.entries[$0]?.active == true }
        if batch.isEmpty { batchKey = nil }
        reconcileMessages(previousItems)
        return notices.filter { seen.insert($0).inserted }
    }

    private mutating func reconcileMessages(_ previousItems: [Item]) {
        guard !messages.isEmpty else { return }
        let prior = Set(previousItems.map(\.id))
        let firstLoaded = previousItems.first?.pos ?? 0
        for item in snapshot.items where item.pos >= firstLoaded && !prior.contains(item.id) {
            guard case .userMessage(let message) = item.body, let parent = item.parent,
                let agent = index.calls[parent],
                let i = messages.firstIndex(where: { m in
                    if case .failed = m.state { return false }
                    return m.agent == agent && m.text == message.text
                })
            else { continue }
            messages.remove(at: i)
            if messages.isEmpty { return }
        }
    }

    public mutating func respond(
        to card: PendingInteractionCard, with answer: InteractionAnswer, device: String, key: String
    ) -> RespondParams? {
        let current = self.card
        return answers.begin(answer, to: card, current: current, session: snapshot.session, device: device, key: key)
    }

    /// Only a matching successful reply retires the card. A snapshot may already have replaced it.
    public mutating func finishAnswer(_ request: RespondParams, error: (any Error)? = nil, machine: String = "") {
        guard answers.finish(request, error: error, machine: machine), error == nil else { return }
        retire(request)
    }

    mutating func retire(_ request: RespondParams) {
        guard let pending, pending.id == request.interaction, pending.occurrence == request.occurrence else { return }
        answered.insert(Answer(pending))
        var next = snapshot
        next.interactions.removeAll { Answer($0) == Answer(pending) }
        let waiting = next.interactions.first { $0.state.isOpen }
        next.state.waitingOn = waiting?.kind
        next.state.activity = waiting == nil ? .working : .waiting
        apply(next)
    }

    private var messageCapability: AgentMessageParams? {
        guard let value = snapshot.capabilities["session.agent_message@1"] else { return nil }
        return try? JSONValue.object(value).decode(as: AgentMessageParams.self)
    }

    public func canCompose(_ id: String) -> Bool {
        self[id]?.agent != nil && self[id]?.indexed == true && messageCapability != nil
    }
    public func canSend(_ id: String) -> Bool {
        canCompose(id) && (self[id]?.status != "running" || messageCapability?.whileRunning == .queue)
    }

    public mutating func send(agent: String, text: String, key: String) -> SessionAgentMessageParams? {
        guard canSend(agent), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            !messages.contains(where: { $0.id == key })
        else { return nil }
        messages.append(
            .init(id: key, agent: agent, text: text, state: self[agent]?.status == "running" ? .queued : .delivered))
        return .init(session: snapshot.session, agent: agent, text: text, idempotencyKey: key)
    }

    mutating func retryMessage(_ key: String) -> SessionAgentMessageParams? {
        guard let i = messages.firstIndex(where: { $0.id == key && $0.canRetry }),
            canSend(messages[i].agent)
        else { return nil }
        let message = messages[i]
        messages[i].canRetry = false
        messages[i].state = self[message.agent]?.status == "running" ? .queued : .delivered
        return .init(session: snapshot.session, agent: message.agent, text: message.text, idempotencyKey: key)
    }

    public mutating func acknowledge(key: String, result: Message.State, canRetry: Bool = false) {
        guard let i = messages.firstIndex(where: { $0.id == key }) else { return }
        messages[i].state = result
        messages[i].canRetry = canRetry
    }

    private var stopCapability: BackgroundStopParams? {
        guard let value = snapshot.capabilities["session.background_stop@1"] else { return nil }
        return try? JSONValue.object(value).decode(as: BackgroundStopParams.self)
    }

    public func canStop(_ id: String) -> Bool {
        guard let entry = self[id], entry.active, let cap = stopCapability else { return false }
        if entry.agent != nil {
            return cap.perTask.contains(.subagent) && entry.status == "running"
                && (entry.task == nil || entry.task?.stoppable == true)
        }
        guard let task = entry.task, task.stoppable == true else { return false }
        return cap.perTask.contains { $0.rawValue == task.kind.rawValue }
    }

    private var commands: [BackgroundEntry] {
        index.entries.values.filter { $0.task?.kind == .shell && $0.active && $0.status == "running" }
    }
    public var canStopAll: Bool { stopCapability?.stopAll == true && commands.contains(where: \.root) }
    public var stoppingAll: Bool { !batch.isEmpty }
    public func isStopping(_ id: String) -> Bool { stopping[id] != nil }

    public func stopError(_ id: String?) -> SessionFailure? { errors[id] }

    public mutating func stop(_ id: String?, key: String) -> SessionBackgroundStopParams? {
        if let id {
            guard canStop(id), !batch.contains(id), stopping[id] == nil else { return nil }
            stopping[id] = key
        } else {
            guard canStopAll, !stoppingAll, !commands.contains(where: { isStopping($0.id) }) else { return nil }
            batchKey = key
            batch = Set(commands.map(\.id))
        }
        errors[id] = nil
        return .init(session: snapshot.session, task: id, all: id == nil ? true : nil, idempotencyKey: key)
    }

    mutating func rejectStop(_ request: SessionBackgroundStopParams, failure: SessionFailure) {
        if let id = request.task {
            guard let key = stopping[id], key == request.idempotencyKey else { return }
            stopping[id] = nil
        } else {
            guard let batchKey, batchKey == request.idempotencyKey else { return }
            self.batchKey = nil
            batch.removeAll()
        }
        errors[request.task] = failure
    }
}

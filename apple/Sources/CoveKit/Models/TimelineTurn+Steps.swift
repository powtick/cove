/// Consecutive process items share one chronological stack; running calls stay in place.
public enum TurnStep: Identifiable, Hashable, Sendable {
    case commentary(id: String, text: String, streaming: Bool)
    case created(SessionCreation)
    case tool(TimelineToolCall)
    case thinking(id: String, text: String, isSummary: Bool, durationMs: Int?, streaming: Bool, startedAtISO: String?)

    public var id: String {
        switch self {
        case .created(let row): "created-\(row.peer.id)"
        case .tool(let call): call.id
        case .thinking(let id, _, _, _, _, _), .commentary(let id, _, _): id
        }
    }

    /// True for still-actionable items (background cards and pending approvals) that stay visible when collapsed.
    public var staysVisible: Bool {
        guard case .tool(let call) = self else { return false }
        return call.staysVisible
    }

    /// Tool calls and thinking fold into a process group; commentary, creations and still-actionable calls stand alone.
    var joinsGroup: Bool {
        switch self {
        case .tool(let call): !call.staysVisible
        case .thinking: true
        case .commentary, .created: false
        }
    }
}

/// What a process run draws (components §6 “Process group”): a step on its own line, or one line for the tool calls
/// and thinking between two standalone steps.
public enum TurnBlock: Identifiable, Hashable, Sendable {
    case step(TurnStep)
    case group(ProcessGroup)

    public var id: String {
        switch self {
        case .step(let step): step.id
        case .group(let group): group.id
        }
    }

    public var staysVisible: Bool {
        guard case .step(let step) = self else { return false }
        return step.staysVisible
    }

    /// Splits a run at each standalone step: everything between two of them is one group, however short.
    public static func blocks(of steps: [TurnStep], lastItemID: String?) -> [TurnBlock] {
        var blocks: [TurnBlock] = []
        var pending: [TurnStep] = []
        func flush() {
            // Everything between two standalone items is one group, however short: the line never changes shape.
            guard let first = pending.first, let last = pending.last else { return }
            blocks.append(.group(ProcessGroup(first: first, steps: pending, isLast: last.id == lastItemID)))
            pending = []
        }
        for step in steps {
            if step.joinsGroup {
                pending.append(step)
            } else {
                flush()
                blocks.append(.step(step))
            }
        }
        flush()
        return blocks
    }
}

/// Tool calls and thinking drawn as one line that opens to them in order.
public struct ProcessGroup: Identifiable, Hashable, Sendable {
    public let id: String
    public let steps: [TurnStep]
    public let summary: ProcessSummary
    /// The turn's latest item belongs to this group, so while the turn runs its line shows the current step.
    public let isLast: Bool

    init(first: TurnStep, steps: [TurnStep], isLast: Bool) {
        id = "group-\(first.id)"
        self.steps = steps
        summary = ProcessSummary(steps)
        self.isLast = isLast
    }
}

/// A process group's line: how many calls of each kind and thoughts, and the step it leads with.
public struct ProcessSummary: Hashable, Sendable {
    public enum Category: Hashable, Sendable {
        case read, edit, run, search, fetch, tool

        init(_ kind: TimelineToolCall.Kind) {
            switch kind {
            case .read: self = .read
            case .edit, .write: self = .edit
            case .execute: self = .run
            case .search, .webSearch: self = .search
            case .fetch: self = .fetch
            case .think, .mcp, .task, .todo, .other: self = .tool
            }
        }
    }

    public struct Count: Hashable, Sendable {
        public let category: Category
        public let count: Int
    }

    public enum Failure: Hashable, Sendable {
        case message(String)
        case exitCode(Int)
        case unknown
    }

    /// The leading step: one still running, else the latest. `kind` is nil for thinking, whose `title` is empty.
    public struct Current: Hashable, Sendable {
        public let id: String
        public let kind: TimelineToolCall.Kind?
        public let title: String
        public let isRunning: Bool
        public let startedAtISO: String?
        public let durationMs: Int?
        public let failure: Failure?
    }

    /// Calls by category in the order each first appeared, and thoughts counted apart.
    public struct Tally: Hashable, Sendable {
        public let counts: [Count]
        public let thoughts: Int

        init(_ steps: [TurnStep]) {
            var order: [Category] = []
            var tally: [Category: Int] = [:]
            var thoughts = 0
            for step in steps {
                switch step {
                case .tool(let call):
                    let category = Category(call.kind)
                    if tally[category] == nil { order.append(category) }
                    tally[category, default: 0] += 1
                case .thinking: thoughts += 1
                case .commentary, .created: break
                }
            }
            counts = order.map { Count(category: $0, count: tally[$0] ?? 0) }
            self.thoughts = thoughts
        }

        private init(counts: [Count], thoughts: Int) {
            self.counts = counts
            self.thoughts = thoughts
        }

        /// The same tally without one of its steps.
        func removing(_ step: TurnStep) -> Tally {
            switch step {
            case .tool(let call):
                let category = Category(call.kind)
                let counts = counts.compactMap { count in
                    count.category != category
                        ? count : count.count > 1 ? Count(category: category, count: count.count - 1) : nil
                }
                return Tally(counts: counts, thoughts: thoughts)
            case .thinking: return Tally(counts: counts, thoughts: thoughts - 1)
            case .commentary, .created: return self
            }
        }
    }

    /// Every step of the group, for its finished line.
    public let all: Tally
    /// The steps before `current`, which the running line counts after it.
    public let beforeCurrent: Tally
    public let current: Current?

    init(_ steps: [TurnStep]) {
        all = Tally(steps)
        // Parallel calls: one still running leads the line even when a later one has finished.
        let lead = steps.last { Current($0)?.isRunning == true } ?? steps.last
        beforeCurrent = lead.map(all.removing) ?? all
        current = lead.flatMap(Current.init)
    }

    /// What a group's line shows (components §6 “Process group”).
    public enum Line: Hashable, Sendable {
        /// The running turn's latest step, running or just failed, leads; then the counts of the steps before it.
        case step(Current, counts: Tally)
        /// The running turn sits between two steps: its word (“Thinking”, “Interrupting”) leads; then the counts of
        /// every step.
        case between(String, counts: Tally)
        /// Only the counts of every step.
        case counts(Tally)
    }

    /// The group's line: `isCurrent` while the running turn's latest item is in it, `betweenSteps` (its word) while
    /// that turn sits between two steps. Opened, the line is only the counts; what happens now is then in the list.
    public func line(isCurrent: Bool, betweenSteps: String?, isOpen: Bool) -> Line {
        guard isCurrent, !isOpen else { return .counts(all) }
        if let current, current.isRunning || current.failure != nil { return .step(current, counts: beforeCurrent) }
        return betweenSteps.map { .between($0, counts: all) } ?? .counts(all)
    }
}

extension ProcessSummary.Current {
    init?(_ step: TurnStep) {
        switch step {
        case .tool(let call):
            self.init(
                id: call.id, kind: call.kind, title: call.title,
                isRunning: call.status == .running && !call.waitingForAnswer,
                startedAtISO: call.startedAtISO, durationMs: call.durationMs,
                failure: call.status == .failed ? ProcessSummary.Failure(call.parts) : nil)
        case .thinking(let id, _, _, let durationMs, _, let startedAtISO):
            self.init(
                id: id, kind: nil, title: "", isRunning: durationMs == nil, startedAtISO: startedAtISO,
                durationMs: durationMs,
                failure: nil)
        case .commentary, .created:
            return nil
        }
    }
}

extension ProcessSummary.Failure {
    /// The first non-empty line of the call's error, else its non-zero exit code.
    init(_ parts: [TimelineToolPart]) {
        for part in parts {
            if case .error(_, let message) = part,
                let line = message.split(whereSeparator: \.isNewline).first(where: {
                    !$0.allSatisfy(\.isWhitespace)
                })
            {
                self = .message(String(line))
                return
            }
        }
        for part in parts {
            if case .command(_, _, let exitCode?, _, _, _, _, _) = part, exitCode != 0 {
                self = .exitCode(exitCode)
                return
            }
        }
        self = .unknown
    }
}

public struct TurnActivity: Hashable, Sendable {
    public let id: String
    public let kind: TimelineToolCall.Kind
    public let object: String?
    public let since: String
}

extension TimelineTurn {
    /// The latest item draws inside a process group, so while the turn runs that group's line says what happens now,
    /// the moments between two steps included (components §6 “Process group”).
    public var endsInProcessGroup: Bool {
        switch items.last {
        case .toolCall(let call): TurnStep.tool(call).joinsGroup
        case .reasoning: true
        default: false
        }
    }

    public typealias StepGroups = (
        firstID: String?, groups: [String: [TurnStep]], blocks: [String: [TurnBlock]], exceptions: [TurnStep]
    )

    /// Index each consecutive process run at its own chronological position, with the blocks it draws.
    public func stepGroups(live: Bool = false) -> StepGroups {
        var exceptions: [TurnStep] = []
        var groups: [String: [TurnStep]] = [:]
        var firstID: String?
        var currentID: String?
        for item in items {
            let step: TurnStep
            switch item {
            case .created(let row): step = .created(row)
            case .toolCall(let call):
                step = .tool(call)
                if call.staysVisible { exceptions.append(step) }
            case .reasoning(let id, let text, let isSummary, let durationMs, let streaming, let startedAtISO):
                step = .thinking(
                    id: id, text: text, isSummary: isSummary, durationMs: durationMs, streaming: streaming,
                    startedAtISO: startedAtISO)
            case .commentary(let id, let text, let streaming):
                step = .commentary(id: id, text: text, streaming: streaming)
            default:
                currentID = nil
                continue
            }
            let key = currentID ?? item.id
            currentID = key
            firstID = firstID ?? key
            groups[key, default: []].append(step)
        }
        let lastItemID = items.last?.id
        let blocks = groups.mapValues { TurnBlock.blocks(of: $0, lastItemID: lastItemID) }
        return (firstID, groups, blocks, exceptions)
    }
}

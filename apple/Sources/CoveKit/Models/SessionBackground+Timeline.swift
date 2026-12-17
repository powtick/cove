import AgentBridgeKit

extension BackgroundSnapshot {
    init(_ snapshot: SessionSnapshot) {
        let session = snapshot.session
        self.init(
            session: session.id, title: session.title ?? session.agent.name ?? session.agent.id,
            now: session.updatedAt, goal: session.activeGoalText, capabilities: session.capabilities,
            state: session.state,
            turns: snapshot.turns, items: snapshot.items, interactions: snapshot.interactions,
            tails: [:], events: [:])
    }
}

extension SessionBackground {
    public struct Wake: Sendable {
        public let source: BackgroundEntry?
        public let text: String
    }

    public func wake(for turnID: String) -> Wake? {
        guard snapshot.capabilities.supports("session.background_wake@1"),
            let wake = snapshot.turns.first(where: { $0.id == turnID })?.wake
        else { return nil }
        let source = (wake.agent ?? wake.task).flatMap { self[$0] }
        let event = snapshot.items.first {
            guard $0.turn == turnID, case .backgroundEvent = $0.body else { return false }
            return wake.event == nil || $0.id == wake.event
        }
        if let event, case .backgroundEvent(let body) = event.body {
            return Wake(source: source, text: body.text)
        }
        return source.map { Wake(source: $0, text: "") }
    }

    /// The parent in the transcript is a launch item id, not an agent id. Keep fold exceptions
    /// attached to their original tool calls so a collapsed turn still exposes its background work.
    public func turns(for agentID: String?) -> [TimelineTurn] {
        let launch = agentID.flatMap { index.launches[$0] }
        let entry = agentID.flatMap { self[$0] }
        let interactions = Dictionary(
            snapshot.interactions.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        var emitted = Set<String>()
        let waiting = Set(snapshot.interactions.filter(\.state.isOpen).compactMap(\.toolCall))
        let scoped = snapshot.items.filter {
            ($0.hidden != true || creationsByItem[$0.id] != nil)
                && (agentID == nil
                    ? ($0.parent == nil && $0.actor.kind != .subagent) : launch != nil && $0.parent == launch?.id)
        }.sorted { $0.pos < $1.pos }
        let items = Dictionary(grouping: scoped, by: \.turn)
        let lastTurn = scoped.last?.turn ?? launch?.turn
        var output: [TimelineTurn] = []
        for turn in snapshot.turns.sorted(by: { $0.pos < $1.pos }) {
            var lines: [TimelineItem] = []
            if let launch, launch.turn == turn.id, case .toolCall(let call) = launch.body {
                lines.append(
                    .userMessage(
                        id: launch.id,
                        text: call.input["prompt"]?.stringValue ?? call.input.stringValue ?? launch.fallback,
                        origin: .agent(sessionID: snapshot.session, label: snapshot.title), attachments: [],
                        timestampISO: launch.createdAt.rawValue))
            }
            let openTurns = Set(snapshot.interactions.filter(\.state.isOpen).map(\.turn))
            let turnItems = items[turn.id] ?? []
            let lastProcessIndex = turnItems.lastIndex { item in
                if creationsByItem[item.id]?.isEmpty == false { return true }
                guard item.hidden != true else { return false }
                switch item.body {
                case .toolCall, .reasoning: return true
                case .agentMessage(let message):
                    return message.delivery != .async && message.phase == .commentary
                default: return false
                }
            }
            for (offset, item) in turnItems.enumerated() {
                let nextVisibleAt = turnItems[(offset + 1)...].first { $0.hidden != true }?.createdAt
                let value =
                    item.hidden == true
                    ? nil
                    : SessionProjector.projectItem(
                        item, streamed: streams[item.id], waiting: waiting.contains(item.id),
                        interactionsByID: interactions, sessionTitles: [:],
                        taskNames: [:], deviceNames: [:], agentName: "", localDeviceID: nil,
                        emittedInteractionIDs: &emitted,
                        beforeLastProcess: lastProcessIndex.map { offset < $0 } ?? false,
                        reasoningEndISO: nextVisibleAt?.rawValue ?? turn.endedAt?.rawValue)
                SessionProjector.appendItem(
                    value, backgroundID: index.calls[item.id], creations: creationsByItem[item.id], to: &lines)
            }
            let current = turn.id == lastTurn ? entry : nil
            if let current, let result = current.agent?.result, !result.isEmpty,
                !lines.contains(where: {
                    if case .agentMessage(_, let text, _) = $0 { return text == result }
                    return false
                })
            {
                lines.append(.agentMessage(id: "result-\(current.id)", text: result, isStreaming: false))
            }
            guard !lines.isEmpty || (agentID == nil && turn.wake != nil) else { continue }
            let state = current?.status ?? turn.status.rawValue
            let duration = current == nil ? turn.durationMs : current?.durationMs
            output.append(
                TimelineTurn(
                    id: turn.id, status: .init(rawValue: state) ?? .unknown,
                    startedAtISO: (current?.startedAt ?? turn.startedAt).rawValue,
                    endedAtISO: (current == nil ? turn.endedAt : current?.endedAt)?.rawValue,
                    durationSeconds: duration.map { Double($0) / 1000 }, items: lines,
                    hasUserMessage: lines.contains {
                        if case .userMessage = $0 { return true }
                        return false
                    },
                    hasOpenInteraction: openTurns.contains(turn.id)))
        }
        return output
    }
}

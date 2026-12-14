#if DEBUG
    import AgentBridgeKit
    import Foundation

    extension BackgroundSnapshot {
        public static func preview(_ name: String, from data: Data, card: String? = nil, cards: Data? = nil) throws
            -> Self?
        {
            let decoder = JSONDecoder()
            guard var sample = try decoder.decode([String: Self].self, from: data)[name] else { return nil }
            guard let card else { return sample }
            guard let cards, let request = try decoder.decode([String: Interaction].self, from: cards)[card] else {
                return nil
            }
            sample.interactions = [request]
            sample.state.waitingOn = request.kind
            return sample
        }
    }

    extension SessionBackground {
        public enum Command: Sendable {
            case prompt(String)
            case message(SessionAgentMessageParams)
            case stop(SessionBackgroundStopParams)
            case respond(RespondParams)
        }

        /// Acknowledgements and index updates are separate events, just as they would be from a hub.
        public mutating func simulate(_ command: Command, now: Date, id: String) {
            var snapshot = self.snapshot
            snapshot.now = Timestamp(now)
            switch command {
            case .prompt(let text):
                Self.append(text, to: &snapshot, parent: nil, id: id)
            case .message(let request):
                guard let key = request.idempotencyKey else { return }
                if self[request.agent]?.status == "running" {
                    acknowledge(key: key, result: .queued)
                } else {
                    acknowledge(key: key, result: .delivered)
                }
                return
            case .respond(let request):
                finishAnswer(request)
                return
            case .stop(let request):
                if let task = request.task, !isStopping(task) { return }
                if request.all == true && !stoppingAll { return }
                let end = snapshot.now
                if let i = snapshot.state.subagents?.firstIndex(where: { $0.id == request.task }) {
                    snapshot.state.subagents?[i].status = .cancelled
                    snapshot.state.subagents?[i].endedAt = end
                }
                if var bg = snapshot.state.background {
                    let matching = (bg.tasks ?? []).filter {
                        request.all == true ? $0.kind == .shell && BackgroundEntry.active($0) : $0.id == request.task
                    }
                    let ids = Set(matching.map(\.id))
                    bg.tasks?.removeAll { ids.contains($0.id) }
                    let done = matching.map { task in
                        var value = task
                        value.status = .cancelled
                        value.endedAt = end
                        value.stoppable = false
                        return value
                    }
                    bg.ended = Array((done + (bg.ended ?? [])).prefix(Self.endedLimit))
                    snapshot.state.background = bg
                }
            }

            apply(snapshot)
        }

        /// MAX_ENDED_TASKS in @agent-bridge/protocol (status.background@1 ended.maxItems).
        private static let endedLimit = 32

        public mutating func deliverQueued(now: Date) {
            let queued = messages.filter { $0.state == .queued }
            guard !queued.isEmpty else { return }
            var snapshot = self.snapshot
            snapshot.now = Timestamp(now)
            for message in queued {
                guard let launch = index.launches[message.agent] else { continue }
                Self.append(message.text, to: &snapshot, parent: launch, id: message.id)
            }
            apply(snapshot)
        }

        private static func append(_ text: String, to snapshot: inout BackgroundSnapshot, parent: Item?, id: String) {
            guard
                var message = snapshot.items.first(where: {
                    if case .userMessage = $0.body { return true }
                    return false
                })
            else { return }
            let position = (snapshot.items.last?.pos ?? 0) + 1
            if parent == nil {
                snapshot.turns.append(
                    Turn(
                        id: "turn-\(id)", pos: position, initiator: message.actor, status: .completed,
                        startedAt: snapshot.now, endedAt: snapshot.now))
            }
            guard let turn = parent?.turn ?? snapshot.turns.last?.id else { return }
            message.id = id
            message.turn = turn
            message.pos = position + 1
            message.parent = parent?.id
            message.createdAt = snapshot.now
            message.body = .userMessage(.init(text: text, origin: .client))
            snapshot.items.append(message)
        }

    }
#endif

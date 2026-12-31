#if DEBUG
    import AgentBridgeKit
    import Foundation
    import Observation

    /// The in-memory hub for the event interaction checks. It is never in a release build.
    @Observable @MainActor public final class EventFixture {
        public var info: PluginGetResult
        public var events: [PluginEvent]
        public var turns: [TimelineTurn] = []
        public init(info: PluginGetResult, events: [PluginEvent]) {
            self.info = info
            self.events = events
        }

        func list(_ p: PluginEventsParams) -> PluginEventsResult {
            let all = events.filter { e in
                (p.event == nil || e.id == p.event) && (p.entry == nil || e.entry == p.entry)
                    && (p.type == nil || e.type == p.type)
            }
            var sources: [PluginAccount] = []
            for e in events { if let source = e.source, !sources.contains(source) { sources.append(source) } }
            return .init(items: all, cursor: .init(epoch: 1, seq: 1), total: all.count, sources: sources)
        }

        func save(_ rule: PluginUpdateParams.Inbox, in domain: DomainModel) {
            info.inbox = rule.enabled ? [.init(type: rule.type, sources: rule.sources)] : []
            info.plugin.version += 1
            domain.plugins.accept(info.plugin)
            for i in events.indices {
                let allowed = rule.sources?.contains { $0.id == events[i].source?.id } ?? true
                if !rule.enabled || !allowed, let key = events[i].entry {
                    events[i].entry = nil
                    domain.apply(inbox: nil, removes: [key])
                }
            }
        }

        public func remove(_ id: String, in domain: DomainModel) {
            domain.apply(inbox: nil, removes: [id])
        }

        func test(in domain: DomainModel) {
            guard var e = events.first else { return }
            e.id = "test-\(events.count)"
            e.test = true
            e.key = e.id
            e.entry = nil
            e.at = .init(Date())
            if let rule = info.inbox?.first, rule.sources?.contains(where: { $0.id == e.source?.id }) != false,
                var entry = domain.inbox.values.first(where: { $0.plugin == e.plugin })
            {
                entry.id = e.id
                entry.request = e.id
                entry.event?.count = 1
                entry.event?.test = true
                entry.at = e.at
                e.entry = e.id
                domain.apply(inbox: [entry], removes: nil)
            }
            events.insert(e, at: 0)
        }

        func destinations(in domain: DomainModel, kind: EventDestination.Kind, query: String, session: String?)
            -> [EventDestination.Choice]
        {
            let choices: [EventDestination.Choice]
            switch kind {
            case .session:
                choices = domain.sessions.values.filter {
                    (session == nil || session == $0.summary.id) && $0.summary.agent.id != AutomationText.terminalAgent
                }.map { .init($0, device: domain.devices[$0.device]?.name ?? "") }
            case .topic: choices = domain.topics.values.map(EventDestination.Choice.init)
            }
            return choices.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }.sorted {
                $0.title < $1.title
            }
        }

        func deliver(_ group: [PluginEvent], to id: String, caption: String) {
            let ids = Set(group.map(\.id))
            for index in events.indices where ids.contains(events[index].id) {
                events[index].entry = nil
                events[index].session = id
            }
            let cards = group.compactMap { e in
                DeliveredEvent(
                    .object([
                        "id": .string(e.id), "plugin": .string(e.plugin), "name": .string(info.plugin.name),
                        "icon": .string("mail"), "title": .string(e.title), "actor": .string(e.actor?.name ?? ""),
                        "source": .string(e.source?.name ?? ""), "at": .string(e.at.rawValue),
                    ]))
            }
            let start = Date().ISO8601Format()
            turns = [
                TimelineTurn(
                    id: "events", status: .completed, startedAtISO: start, endedAtISO: start,
                    items: [
                        .userMessage(
                            id: "received", text: caption, origin: .you(deviceName: nil), attachments: [],
                            timestampISO: start, events: cards)
                    ], hasUserMessage: true, startsWithPrompt: true)
            ]
        }
    }
#endif

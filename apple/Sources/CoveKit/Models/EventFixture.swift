#if DEBUG
    import AgentBridgeKit
    import Foundation
    import Observation

    /// The in-memory hub for the event interaction checks. It is never in a release build.
    @Observable @MainActor public final class EventFixture {
        public var info: PluginGetResult
        /// The newest first.
        public private(set) var events: [PluginEvent]
        public private(set) var turns: [TimelineTurn] = []
        /// What was marked, and how often each entry changed.
        private var states: [String: InboxEntry.State] = [:]
        private var versions: [String: Int] = [:]
        private var receipts: [(id: String, session: String, events: Set<String>)] = []

        /// The month of mail both clients' samples have, moved so that its newest came just now. What went to a session
        /// went to one of `sessions`.
        public init?(sample: Data, plugin: Plugin, sessions: [String]) {
            struct DataSet: Decodable {
                let type: PluginEventType
                let history: [JSONObject]
            }
            guard let fixture = try? JSONDecoder().decode(DataSet.self, from: sample),
                let newest = fixture.history.first.flatMap(Self.date)
            else { return nil }
            let manifest = PluginManifest(
                schema: 1, id: "mail", name: "Mail", description: plugin.description, version: "0.3.0", server: [],
                events: [fixture.type])
            let shift = Date(timeIntervalSinceNow: -60).timeIntervalSince(newest)
            var given: [String] = []
            events = fixture.history.enumerated().compactMap { i, one -> PluginEvent? in
                var one = one
                let at = JSONValue.string(((Self.date(one) ?? newest) + shift).ISO8601Format())
                (one["at"], one["received_at"]) = (at, at)
                (one["id"], one["plugin"]) = (.string("event-\(i)"), .string(plugin.id))
                one["type"] = .string(fixture.type.type)
                if one["body"] == nil, one["blocks"] == nil { one["body"] = one["title"] }
                if one["entry"] != nil { one["version"] = .number(1) }
                if let to = one["session"]?.stringValue, !sessions.isEmpty {
                    if !given.contains(to) { given.append(to) }
                    let index = given.firstIndex(of: to) ?? 0
                    one["session"] = .string(sessions[index % sessions.count])
                }
                guard let data = try? JSONEncoder().encode(one) else { return nil }
                return try? JSONDecoder().decode(PluginEvent.self, from: data)
            }
            info = PluginGetResult(
                plugin: plugin, manifest: manifest, settings: [:], inbox: [.init(type: fixture.type.type)])
        }

        var loginFields: [PluginLoginField] = []

        public func configure(fields: [String]) {
            let plugin = info.plugin
            let accounts = plugin.availableAccounts
            guard !accounts.isEmpty else { return }
            for i in events.indices {
                let member = accounts[(i + 2) % accounts.count]
                events[i].account = .init(id: member.id, name: member.name)
            }
            info.manifest.tools = plugin.tools.map {
                .init(
                    name: $0.name, title: $0.title, description: $0.title, access: $0.name == "send" ? .write : .read,
                    inputSchema: [:])
            }
            loginFields = fields.enumerated().map { index, label in
                .init(key: "field-\(index)", label: label, type: index == 1 ? .password : nil, required: index < 2)
            }
        }

        func add(in domain: DomainModel) {
            info.plugin.adding = .init(id: "demo-login", turn: 1, step: .form(.init(fields: loginFields)))
            domain.plugins.accept(info.plugin)
        }

        private nonisolated static func date(_ event: JSONObject) -> Date? {
            event["at"]?.stringValue.flatMap { try? Date($0, strategy: .iso8601) }
        }

        private func upTo(_ id: String?) -> ArraySlice<PluginEvent> {
            guard let id, let at = events.firstIndex(where: { $0.id == id }) else { return events[...] }
            return events[at...]
        }

        func list(_ p: PluginEventsParams, in domain: DomainModel) -> PluginEventsResult {
            let all = upTo(p.through).filter { e in
                (p.event == nil || e.id == p.event) && (p.entry == nil || e.entry == p.entry)
                    && (p.type == nil || e.type == p.type) && (p.account == nil || p.account == e.account?.id)
            }
            let start = p.after.flatMap { after in all.firstIndex { $0.id == after } }.map { $0 + 1 } ?? 0
            let items = Array(all.dropFirst(start).prefix(p.limit ?? 50))
            var sources: [PluginAccount] = []
            for e in events {
                if var source = e.source {
                    source.account = e.account?.id
                    if !sources.contains(source) { sources.append(source) }
                }
            }
            var page = PluginEventsResult(
                items: items, next: start + items.count < all.count ? items.last?.id : nil,
                cursor: .init(epoch: 1, seq: 1), total: all.count, sources: sources)
            if p.event != nil, let e = items.first {
                page.destinations = .init(
                    hasSessions: !domain.sessions.isEmpty, hasTopics: !domain.topics.isEmpty, previous: nil)
                page.deliveryID = receipts.last { $0.events.contains(e.id) }?.id
                if let entry = e.entry { page.entryCount = upTo(e.id).count { $0.entry == entry } }
            }
            return page
        }

        /// The rows its events are, as a hub has them.
        public func rows() -> [InboxEntry] {
            var rows: [InboxEntry] = []
            for (entry, group) in Dictionary(grouping: events.filter { $0.entry != nil }, by: { $0.entry ?? "" }) {
                guard let e = group.first, states[entry] != .done else { continue }
                var row = InboxEntry(
                    id: entry, kind: .pending, state: states[entry] ?? .open, version: versions[entry] ?? 1,
                    request: e.id, occurrence: e.id, waits: false, title: e.title, at: e.at, seen: false)
                row.interactionKind = "plugin_event"
                row.pluginAccount = e.account?.name
                (row.plugin, row.pluginName, row.pluginIcon) = (e.plugin, info.plugin.name, "mail")
                row.event = .init(
                    type: e.type, actor: e.actor?.name, source: e.source?.name, test: e.test == true,
                    count: group.count)
                rows.append(row)
            }
            return rows
        }

        private func show(in domain: DomainModel) {
            let rows = rows()
            let left = Set(rows.map(\.id))
            domain.apply(
                inbox: rows, removes: domain.inbox.values.filter { $0.event != nil && !left.contains($0.id) }.map(\.id))
        }

        /// Answers with the entry that was marked: what a card showed is one of its own where more came since.
        public func mark(_ id: String, _ state: InboxEntry.State, through: String?, in domain: DomainModel) -> String {
            var marked = id
            if let through, events.first(where: { $0.entry == id })?.id != through {
                marked = "\(id)/\(through)"
                let shown = Set(upTo(through).filter { $0.entry == id }.map(\.id))
                for i in events.indices where shown.contains(events[i].id) { events[i].entry = marked }
            }
            for entry in Set([id, marked]) { versions[entry, default: 1] += 1 }
            states[marked] = state
            show(in: domain)
            return marked
        }

        func save(_ rule: PluginUpdateParams.Inbox, in domain: DomainModel) {
            info.inbox = rule.enabled ? [.init(type: rule.type, sources: rule.sources)] : []
            info.plugin.version += 1
            domain.plugins.accept(info.plugin)
            for i in events.indices {
                let allowed = rule.sources?.contains { $0.id == events[i].source?.id } ?? true
                if !rule.enabled || !allowed { events[i].entry = nil }
            }
            show(in: domain)
        }

        /// One more of the newest thread.
        func test(in domain: DomainModel) {
            guard var e = events.first else { return }
            e.id = "test-\(events.count)"
            e.test = true
            e.session = nil
            e.at = .init(Date())
            let wanted = info.inbox?.first.map { rule in rule.sources?.contains { $0.id == e.source?.id } != false }
            if wanted != true { e.entry = nil } else { e.entry = e.entry ?? e.id }
            events.insert(e, at: 0)
            if let entry = e.entry { versions[entry, default: 1] += 1 }
            show(in: domain)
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

        /// It starts nothing: where a new session would, the first there is stands in.
        func deliver(_ p: PluginDeliverParams, in domain: DomainModel) throws -> PluginDeliverResult {
            let group: [PluginEvent]
            if let through = p.through {
                group = upTo(through).filter { $0.entry == p.entry }
            } else {
                let ids = p.events.map(Set.init) ?? receipts.last { $0.id == p.again }?.events ?? []
                group = events.filter { ids.contains($0.id) }
            }
            let first = destinations(in: domain, kind: .session, query: "", session: nil).first?.id
            let session: String? =
                switch p.target {
                case .session(let id): id
                case .topic(let id): domain.topics[id]?.mainSession
                default: first
                }
            guard let session, !group.isEmpty else { throw CoveCallError.notConnected }
            let ids = Set(group.map(\.id))
            for index in events.indices where ids.contains(events[index].id) {
                events[index].entry = nil
                events[index].session = session
            }
            receipts.append((p.requestID, session, ids))
            tell(group, caption: p.text ?? "")
            show(in: domain)
            return .init(session: session, inputID: p.requestID)
        }

        private func tell(_ group: [PluginEvent], caption: String) {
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

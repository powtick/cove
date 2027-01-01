import AgentBridgeKit
import Foundation

/// An entry of one domain's inbox.
public struct ScopedEntryID: Hashable, Sendable {
    public let domainID: String
    public let entryID: String

    public init(domainID: String, entryID: String) {
        self.domainID = domainID
        self.entryID = entryID
    }
}

/// One matter that waits for the user (design/inbox.md): a request, something that failed, or work that ended.
public struct InboxItem: Identifiable, Hashable, Sendable {
    public enum Kind: Sendable { case pending, error, done }
    /// Among the others, or put off.
    public enum Place: Sendable { case open, later }
    public enum Tab: CaseIterable, Sendable { case todo, unread, later }
    /// What it came from, in the order the page has them.
    public enum Source: CaseIterable, Sendable { case sessions, topics, automations, plugins }

    public private(set) var id: ScopedEntryID
    public let kind: Kind
    public var place: Place
    public let version: Int
    public let session: ScopedSessionID?
    public private(set) var event: InboxEntry.EventEntry?
    public let plugin: String?
    public let pluginIcon: String?
    public let pluginName: String?
    public let pluginAccount: String?
    public let device: String?
    public let task: ScopedTaskID?
    /// The topic its session is in, while there is such a topic.
    public let topic: ScopedTopicID?
    public let source: Source
    /// The background agent it is about, seen from its session.
    public let rootAgent: String?
    public private(set) var request: String
    public let occurrence: String
    let card: String?
    var asyncQuestion: Bool { kind == .pending && card == "question" && !waits }
    public var pluginRequest: Bool { card == "plugin" }
    /// Its agent stands still until it is answered: it cannot be ticked off.
    public let waits: Bool
    let reason: String?
    let preview: String?
    public private(set) var title: String
    public let agent: String?
    public private(set) var at: String
    public let seen: Bool

    /// What the lists say of its session: the topic it is in, whether an automation opened it, its title and agent.
    struct Session {
        var topic: String?
        var automated = false
        var title: String?
        var agent: String?
    }

    init(domainID: String, entry: InboxEntry, session known: Session?, topics: Set<String>) {
        id = ScopedEntryID(domainID: domainID, entryID: entry.id)
        // A kind from a newer hub is something to read; only what waits or failed is said to.
        kind = entry.kind == .pending ? .pending : entry.kind == .error ? .error : .done
        place = entry.state == .later ? .later : .open
        version = entry.version
        session = entry.session.map { ScopedSessionID(domainID: domainID, sessionID: $0) }
        event = entry.event
        plugin = entry.plugin
        pluginIcon = entry.pluginIcon
        pluginName = entry.pluginName
        pluginAccount = entry.pluginAccount
        device = entry.device
        task = entry.task.map { ScopedTaskID(domainID: domainID, taskID: $0) }
        let inside = (known == nil ? entry.topic : known?.topic).flatMap { topics.contains($0) ? $0 : nil }
        topic = inside.map { ScopedTopicID(domainID: domainID, topicID: $0) }
        source =
            entry.event != nil
            ? .plugins
            : topic != nil ? .topics : entry.task != nil || known?.automated == true ? .automations : .sessions
        rootAgent = entry.background?.rootAgent
        request = entry.request
        occurrence = entry.occurrence
        card = entry.interactionKind
        waits = entry.waits
        reason = entry.reason
        preview = entry.preview
        title = (entry.task == nil ? known?.title : nil) ?? entry.title
        agent = known?.agent ?? entry.agent
        at = entry.at.rawValue
        seen = entry.seen
    }

    /// What an event's card showed of it, as a row of its own.
    func part(_ shown: InboxModel.Glimpse) -> InboxItem {
        var part = self
        part.id = ScopedEntryID(domainID: id.domainID, entryID: "\(id.entryID)/\(shown.through)")
        (part.request, part.title, part.at) = (shown.through, shown.title, shown.at)
        part.event?.count = shown.count
        return part
    }

    public var tab: Tab { place == .later ? .later : kind == .done ? .unread : .todo }

    public var date: Date { TimeFormatter.parseISO8601(at) ?? .distantPast }
}

/// A row the user just moved: as it was, and where it went. `back`: they took that back, and the hub has not said so
/// yet.
public struct InboxMove: Hashable, Sendable {
    public enum Target: Sendable { case done, open, later }

    public let item: InboxItem
    public let to: Target
    public var back = false
    /// Tells two moves of the same entry apart.
    var turn = 0

    public init(item: InboxItem, to: Target, back: Bool = false) {
        self.item = item
        self.to = to
        self.back = back
    }
}

/// A page of the inbox.
public struct InboxPage: Equatable, Sendable {
    /// `moved`: just ticked off or put off, there only to be taken back.
    public struct Row: Identifiable, Hashable, Sendable {
        public let item: InboxItem
        public let moved: Bool
        public var id: ScopedEntryID { item.id }
    }

    public struct Topic: Identifiable, Equatable, Sendable {
        public let id: ScopedTopicID
        public let rows: [Row]
        public var count: Int { rows.count { !$0.moved } }
        public var failed: Bool { rows.contains { !$0.moved && $0.item.kind == .error } }
    }

    public struct Group: Identifiable, Equatable, Sendable {
        public let source: InboxItem.Source
        public let rows: [Row]
        /// Of the topics' group: the topics, the one with the newest first.
        public let topics: [Topic]
        public var id: InboxItem.Source { source }
    }

    public let groups: [Group]
    public let tabs: [InboxItem.Tab: Int]
    public let sources: [InboxItem.Source: Int]
    /// How many wait in the domains the filter hides.
    public let elsewhere: Int
}

/// What the inbox works out from its entries, the same as the desktop (`design/fixtures/inbox.js`, cases in
/// `design/usecases/inbox.json`).
public enum InboxRules {
    public typealias Moves = [ScopedEntryID: InboxMove]

    /// Whether a move still counts. Not once the hub has the entry back where it was (it was taken back there, or
    /// something new came of the matter), nor once one that was only put elsewhere is gone: it is over.
    static func holds(_ move: InboxMove, in items: [InboxItem]) -> Bool {
        guard let now = items.first(where: { $0.id == move.item.id }) else { return move.to == .done }
        if now.version <= move.item.version { return true }
        return move.back ? now.place != move.item.place : now.place == place(move.to)
    }

    private static func place(_ target: InboxMove.Target) -> InboxItem.Place? {
        switch target {
        case .done: nil
        case .open: .open
        case .later: .later
        }
    }

    static func showQuestion(enabled: Bool, live: Bool, state: InboxItem.Place?, dismissed: Bool) -> Bool {
        enabled ? live && state == .open : !dismissed
    }

    /// The entries with what the user just moved where it went; the hub may not have said so yet.
    static func settled(_ items: [InboxItem], _ moves: Moves) -> [InboxItem] {
        let held = moves.values.filter { holds($0, in: items) }
        let ids = Set(held.map(\.item.id))
        return items.filter { !ids.contains($0.id) }
            + held.compactMap { move in
                if move.back { return move.item }
                guard let place = place(move.to) else { return nil }
                var item = move.item
                item.place = place
                return item
            }
    }

    /// What the icon shows: how many wait for the user, and whether there is something to read. Every domain counts.
    public static func mark(_ items: [InboxItem], _ moves: Moves = [:]) -> (todo: Int, unread: Bool) {
        let now = settled(items, moves).map(\.tab)
        return (now.count { $0 == .todo }, now.contains(.unread))
    }

    /// A page: its groups with the newest first, how many each tab and each source has, and how many wait in the
    /// domains the filter hides. Rows that only wait to be taken back count nowhere.
    public static func page(
        _ items: [InboxItem], tab: InboxItem.Tab, source: InboxItem.Source?, scope: String?, moves: Moves = [:]
    ) -> InboxPage {
        let now = settled(items, moves)
        let typed = { (item: InboxItem) in source == nil || item.source == source }
        let shown = { (item: InboxItem) in scope == nil || item.id.domainID == scope }
        let here = now.filter(shown)
        let left = moves.values.filter { move in
            !move.back && move.item.tab == tab && shown(move.item) && holds(move, in: items)
        }
        let rows =
            (here.filter { $0.tab == tab }.map { InboxPage.Row(item: $0, moved: false) }
            + left.map { InboxPage.Row(item: $0.item, moved: true) })
            .filter { typed($0.item) }
            .sorted { a, b in
                let order = SessionStatusRules.compareTimestamps(a.item.at, b.item.at)
                return order == 0 ? a.id.entryID > b.id.entryID : order > 0
            }
        let groups = InboxItem.Source.allCases.compactMap { of -> InboxPage.Group? in
            let mine = rows.filter { $0.item.source == of }
            return mine.isEmpty ? nil : InboxPage.Group(source: of, rows: mine, topics: topics(of: mine))
        }
        return InboxPage(
            groups: groups,
            tabs: Dictionary(grouping: here.filter(typed), by: \.tab).mapValues(\.count),
            sources: Dictionary(grouping: here.filter { $0.tab == tab }, by: \.source).mapValues(\.count),
            elsewhere: tab == .todo ? now.count { !shown($0) && $0.tab == .todo && typed($0) } : 0)
    }

    private static func topics(of rows: [InboxPage.Row]) -> [InboxPage.Topic] {
        var order: [ScopedTopicID] = []
        let inside = Dictionary(grouping: rows.filter { $0.item.topic != nil }, by: \.item.topic)
        for topic in rows.compactMap(\.item.topic) where !order.contains(topic) { order.append(topic) }
        return order.map { InboxPage.Topic(id: $0, rows: inside[$0] ?? []) }
    }
}

extension InboxItem {
    /// What it says: the question, what is asked for, the start of the reply or what went wrong, in the words it came
    /// in. Unlike a notification it names the command or file a permission is for.
    public var subtitle: String {
        let identity = pluginAccount.map { [pluginName, $0].compactMap { $0 }.joined(separator: " · ") }
        guard let event else {
            return [identity, title].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let count =
            event.count > 1
            ? String(format: NSLocalizedString("%lld events", comment: "Plugin events in one inbox row"), event.count)
            : nil
        let line = [
            identity, event.test ? NSLocalizedString("Test", comment: "Test event") : nil, event.actor, event.source,
            count,
        ].compactMap(\.self)
            .joined(separator: " · ")
        return line.isEmpty ? (pluginName ?? "") : line
    }

    public var text: String {
        if event != nil { return title }
        let said = preview.flatMap { $0.isEmpty ? nil : $0 }
        switch kind {
        case .pending: return asked(said)
        case .done:
            return said
                ?? (task == nil
                    ? NSLocalizedString("COVE_INBOX_ENDED", value: "Completed", comment: "Work that ended")
                    : AutomationText.notification(.done, reason: nil))
        case .error:
            if task != nil { return said ?? AutomationText.reason(reason) }
            return SessionFailure.reported(said, request: request)
                ?? NSLocalizedString("This turn failed", comment: "Notification")
        }
    }

    private func asked(_ said: String?) -> String {
        func with(_ format: String, _ what: String) -> String { String(format: format, what) }
        let waiting = said ?? NSLocalizedString("Needs action", comment: "Session state")
        switch card {
        case "plugin": return waiting
        case "permission":
            guard let said else { return NSLocalizedString("Approval requested", comment: "Inbox") }
            return with(NSLocalizedString("Approval requested: %@", comment: "Inbox"), said)
        case "plan_approval":
            guard let said else { return waiting }
            return with(NSLocalizedString("Plan approval requested: %@", comment: "Notification"), said)
        case "dialog", "form":
            guard let said else { return NSLocalizedString("Waiting at a screen", comment: "Notification") }
            return with(NSLocalizedString("Confirmation requested: %@", comment: "Notification"), said)
        default: return waiting
        }
    }
}

extension DomainModel {
    var inboxLive: Bool {
        guard let target = inboxTarget, let now = cursors[TopicKey(topic: .inbox)] else { return false }
        return target.epoch == now.epoch && now.seq >= target.seq
    }

    /// What waits in this domain, in no order.
    var inboxItems: [InboxItem] {
        let known = Set(topics.keys)
        return inbox.values.map { entry in
            let session = entry.session.flatMap { sessions[$0] }
            return InboxItem(
                domainID: id, entry: entry,
                session: session.map { session in
                    let title = session.summary.title ?? ""
                    return InboxItem.Session(
                        topic: session.topic, automated: session.origin != nil,
                        title: title.isEmpty ? nil : title, agent: session.summary.agent.id)
                }, topics: known)
        }
    }

    /// Replaces the entries from a fresh `_cove/inbox/list` response.
    public func replaceInbox(_ items: [InboxEntry], cursor: Cursor?) {
        inbox = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor { cursors[TopicKey(topic: .inbox)] = cursor }
    }

    func apply(inbox upserts: [InboxEntry]?, removes: [String]?) {
        for entry in upserts ?? [] { inbox[entry.id] = entry }
        for id in removes ?? [] { inbox.removeValue(forKey: id) }
    }
}

extension AppStore {
    /// Whether there is an inbox: some joined domain's hub has one, or had one when it was last read.
    public var hasInbox: Bool {
        domains.contains { $0.hello == nil ? $0.cursors[TopicKey(topic: .inbox)] != nil : $0.hasModule(.inbox) }
    }

    /// Every domain's entries, whatever the filter shows.
    public var inboxItems: [InboxItem] { domains.flatMap(\.inboxItems) }
}

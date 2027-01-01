import AgentBridgeKit
import Foundation

/// A topic of one domain; two hubs may both have one with the same id.
public struct ScopedTopicID: Hashable, Sendable, Codable {
    public let domainID: String
    public let topicID: String

    public init(domainID: String, topicID: String) {
        self.domainID = domainID
        self.topicID = topicID
    }

    public var storageKey: String { "\(domainID)::\(topicID)" }
}

/// A topic as the pages read it (design/topics.md): a main session and the sessions it sent out.
public struct TopicEntry: Identifiable, Hashable, Sendable {
    public let id: ScopedTopicID
    public let name: String
    public let createdAt: String
    /// The session the user talks to, open or closed.
    public let main: ScopedSessionID
    /// How many of its sessions are open and closed, as its hub counts them.
    public let open: Int
    public let closed: Int
    public let home: TopicHome?
    public let repos: [TopicRepo]?
    public let version: Int

    public init(
        id: ScopedTopicID, name: String, main: String, createdAt: String = "", open: Int = 0, closed: Int = 0,
        version: Int = 1,
        home: TopicHome? = nil, repos: [TopicRepo]? = nil
    ) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.main = ScopedSessionID(domainID: id.domainID, sessionID: main)
        self.open = open
        self.closed = closed
        self.home = home
        self.repos = repos
        self.version = version
    }

    @MainActor init(domain: DomainModel, topic: SessionTopic) {
        let includeRepositories = domain.hasTopicHomes
        self.init(
            id: ScopedTopicID(domainID: domain.id, topicID: topic.id), name: topic.name, main: topic.mainSession,
            createdAt: topic.createdAt.rawValue, open: topic.open, closed: topic.closed, version: topic.version,
            home: includeRepositories ? topic.home : nil, repos: includeRepositories ? topic.repos : nil)
    }

    /// Nothing in it is open any more.
    public var isOver: Bool { open == 0 }
}

/// The list keeps the complete mixed-domain order even when only some live cards can move.
public struct TopicList {
    public let live: [TopicEntry]
    public let ended: [TopicEntry]
    private let all: [String]

    public init(_ topics: [TopicEntry], layout: NavigationLayout, domain: String?) {
        let newest = topics.sorted {
            let order = SessionStatusRules.compareTimestamps($0.createdAt, $1.createdAt)
            return order == 0 ? $0.id.storageKey < $1.id.storageKey : order > 0
        }
        let ordered = layout.ordered(.topics, newest) { $0.id.storageKey }
        all = ordered.map(\.id.storageKey)
        let shown = ordered.filter { domain == nil || domain == $0.id.domainID }
        live = shown.filter { !$0.isOver }
        ended = shown.filter(\.isOver)
    }

    public func place(at index: Int) -> NavigationPlace {
        NavigationPlace(key: .topics, id: live[index].id.storageKey, all: all, visible: live.map(\.id.storageKey))
    }
}

/// A row of a topic's dispatch tree. `open`: not closed; a closed one is in the tree only while something under it is
/// open, or as the main one.
public struct TopicNode: Identifiable, Hashable, Sendable {
    public var id: ScopedSessionID { entry.scopedID }
    public let entry: SessionListEntry
    public let open: Bool
    public let main: Bool
    public let kids: [TopicNode]

    public init(entry: SessionListEntry, open: Bool, main: Bool, kids: [TopicNode]) {
        self.entry = entry
        self.open = open
        self.main = main
        self.kids = kids
    }

    /// It and all under it, all the way down.
    public var everyEntry: [SessionListEntry] { [entry] + kids.flatMap(\.everyEntry) }

    /// Only a user title replaces the main label. The open main row stays bright and never takes selection.
    public var usesMainLabel: Bool { main && (entry.titleSource != .user || entry.title.isEmpty) }
    public var isQuiet: Bool { !open || (!main && (entry.dotState == .none || entry.dotState == .offline)) }
    public func isSelected(from current: ScopedSessionID?) -> Bool { !main && id == current }
}

/// What the topic pages work out from the sessions, the same as the desktop (`design/fixtures/topics.js`, cases in
/// `design/usecases/topics.json`).
public enum TopicRules {
    private static func byAge(_ a: SessionListEntry, _ b: SessionListEntry) -> Bool {
        let order = SessionStatusRules.compareTimestamps(a.openedAt, b.openedAt)
        return order == 0 ? a.scopedID.sessionID < b.scopedID.sessionID : order < 0
    }

    /// Who sent out whom: the main session first with everything under it, then what nobody in the topic sent out
    /// (forks, former main sessions), all in the order they were opened, never by state. `closed`: the ones not in the
    /// tree, the last closed first.
    public static func tree(of topic: TopicEntry, in sessions: [SessionListEntry]) -> (
        tree: [TopicNode], closed: [SessionListEntry]
    ) {
        let inside = sessions.filter { $0.topic == topic.id }.sorted(by: byAge)
        let known = Set(inside.map(\.scopedID))
        var under: [ScopedSessionID?: [SessionListEntry]] = [:]
        for entry in inside {
            let sender = entry.scopedID == topic.main ? nil : entry.sender
            let parent = sender.flatMap { $0 != entry.scopedID && known.contains($0) ? $0 : nil }
            under[parent, default: []].append(entry)
        }
        var placed = Set<ScopedSessionID>()
        func branch(_ entry: SessionListEntry) -> [TopicNode] {
            let kids = (under[entry.scopedID] ?? []).flatMap(branch)
            let main = entry.scopedID == topic.main
            let open = entry.archivedAt == nil
            if !open, !main, kids.isEmpty { return [] }
            placed.insert(entry.scopedID)
            return [TopicNode(entry: entry, open: open, main: main, kids: kids)]
        }
        let outermost = under[nil] ?? []
        let tree =
            outermost.filter { $0.scopedID == topic.main }.flatMap(branch)
            + outermost.filter { $0.scopedID != topic.main }.flatMap(branch)
        let closed = inside.filter { $0.archivedAt != nil && !placed.contains($0.scopedID) }.sorted { a, b in
            let order = SessionStatusRules.compareTimestamps(a.archivedAt ?? "", b.archivedAt ?? "")
            return order == 0 ? byAge(b, a) : order > 0
        }
        return (tree, closed)
    }

    /// What a topic's row shows: the most urgent of all its sessions, and how many wait for the user. Something new to
    /// read counts only in the main session: every one it sent out ends with something new.
    public static func state(of topic: TopicEntry, in sessions: [SessionListEntry]) -> (
        lead: SessionDotState, waiting: Int
    ) {
        let open = sessions.filter { $0.topic == topic.id && $0.archivedAt == nil && $0.hasChat }
        func state(_ entry: SessionListEntry) -> SessionDotState {
            entry.dotState == .unread && entry.scopedID != topic.main ? .none : entry.dotState
        }
        let lead = open.max { a, b in
            if state(a).urgencyRank != state(b).urgencyRank { return state(a).urgencyRank < state(b).urgencyRank }
            if a.since != b.since { return a.since < b.since }
            return a.scopedID.sessionID > b.scopedID.sessionID
        }
        return (lead.map(state) ?? .none, open.count { $0.dotState == .waiting })
    }

    /// The sessions the user could make a topic of, with how many each sent out: the last used first.
    public static func candidates(
        in sessions: [SessionListEntry], topics: Set<ScopedTopicID>, limit: Int
    ) -> [(entry: SessionListEntry, sent: Int)] {
        let sent = Dictionary(grouping: sessions.compactMap(\.sender), by: { $0 }).mapValues(\.count)
        return
            sessions
            .filter { entry in
                entry.archivedAt == nil && entry.hasChat && sent[entry.scopedID] != nil
                    && entry.topic.map(topics.contains) != true
            }
            .sorted {
                let order = SessionStatusRules.compareTimestamps($0.since, $1.since)
                return order == 0 ? $0.scopedID.sessionID < $1.scopedID.sessionID : order > 0
            }
            .prefix(limit).map { ($0, sent[$0.scopedID] ?? 0) }
    }

    /// What a topic of session `main` takes along: `main`, all it sent out and took over from, and so on down, but
    /// nothing that is in another topic.
    public static func takenAlong(by main: ScopedSessionID, in sessions: [SessionListEntry]) -> Set<ScopedSessionID> {
        let free = sessions.filter { $0.topic == nil }
        var inside: Set<ScopedSessionID> = [main]
        var size = 0
        while size != inside.count {
            size = inside.count
            for entry in free
            where entry.sender.map(inside.contains) == true || entry.replacedBy.map(inside.contains) == true {
                inside.insert(entry.scopedID)
            }
        }
        return inside
    }
}

extension DomainModel {
    /// Its topics, the oldest first.
    public var topicEntries: [TopicEntry] {
        topics.values.sorted { ($0.createdAt.rawValue, $0.id) < ($1.createdAt.rawValue, $1.id) }
            .map { TopicEntry(domain: self, topic: $0) }
    }

    /// Replaces the topics from a fresh `_cove/topic/list` response.
    public func replaceTopics(_ items: [SessionTopic], cursor: Cursor?) {
        topics = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor { cursors[TopicKey(topic: .sessionTopics)] = cursor }
    }

    /// One the hub said is gone; its sessions are pushed on their own.
    func drop(topic id: String) { topics.removeValue(forKey: id) }

    /// A topic as an answer has it; one the subscription already moved on from is dropped.
    func accept(_ topic: SessionTopic) {
        guard (topics[topic.id]?.version ?? 0) <= topic.version else { return }
        topics[topic.id] = topic
    }
}

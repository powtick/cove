import AgentBridgeKit
import Foundation

/// Errors thrown by local domain caches.
public enum DomainCacheError: Error, Hashable, Sendable {
    case openFailed(String)
    case queryFailed(String)
    case encodingFailed
    case decodingFailed
}

/// Cached item row stored under a topic and optional key.
public struct CachedTopicItem: Hashable, Sendable, Codable {
    public let itemID: String
    public let sortOrder: Int
    public let payload: JSONValue

    public init(itemID: String, sortOrder: Int, payload: JSONValue) {
        self.itemID = itemID
        self.sortOrder = sortOrder
        self.payload = payload
    }
}

/// Complete cached view of one hub (`docs/architecture/boundary.md`: one cache per hub id).
public struct CachedDomainPartition: Hashable, Sendable {
    public var cursors: [TopicKey: Cursor]
    public var topicItems: [TopicKey: [CachedTopicItem]]
    public var topicValues: [TopicKey: JSONValue]
    public var sessionSnapshots: [String: SessionSnapshot]

    public init(
        cursors: [TopicKey: Cursor] = [:],
        topicItems: [TopicKey: [CachedTopicItem]] = [:],
        topicValues: [TopicKey: JSONValue] = [:],
        sessionSnapshots: [String: SessionSnapshot] = [:]
    ) {
        self.cursors = cursors
        self.topicItems = topicItems
        self.topicValues = topicValues
        self.sessionSnapshots = sessionSnapshots
    }
}

/// Local per-hub offline read cache (`docs/architecture/boundary.md`: one cache per hub id).
///
/// Cache schema changes wipe and reload automatically instead of running migrations.
public protocol DomainCacheStore: Sendable {
    func loadPartition(hubID: String) async throws -> CachedDomainPartition
    func saveCursor(_ cursor: Cursor, for topicKey: TopicKey, hubID: String) async throws
    func replaceTopicItems(
        _ items: [CachedTopicItem],
        for topicKey: TopicKey,
        hubID: String
    ) async throws
    func upsertTopicItems(
        _ upserts: [CachedTopicItem],
        removes: [String],
        for topicKey: TopicKey,
        hubID: String
    ) async throws
    func saveTopicValue(_ value: JSONValue, for topicKey: TopicKey, hubID: String) async throws
    func saveSessionSnapshot(_ snapshot: SessionSnapshot, hubID: String) async throws
    func removeSessionSnapshot(sessionID: String, hubID: String) async throws
    func clear(hubID: String) async throws
}

/// In-memory ``DomainCacheStore`` used in unit tests and cross-platform environments.
public actor InMemoryDomainCacheStore: DomainCacheStore {
    private var partitions: [String: CachedDomainPartition] = [:]

    public init() {}

    public func loadPartition(hubID: String) -> CachedDomainPartition {
        partitions[hubID] ?? CachedDomainPartition()
    }

    public func saveCursor(_ cursor: Cursor, for topicKey: TopicKey, hubID: String) {
        var partition = partitions[hubID] ?? CachedDomainPartition()
        partition.cursors[topicKey] = cursor
        partitions[hubID] = partition
    }

    public func replaceTopicItems(
        _ items: [CachedTopicItem],
        for topicKey: TopicKey,
        hubID: String
    ) {
        var partition = partitions[hubID] ?? CachedDomainPartition()
        partition.topicItems[topicKey] = items.sorted { $0.sortOrder < $1.sortOrder }
        partitions[hubID] = partition
    }

    public func upsertTopicItems(
        _ upserts: [CachedTopicItem],
        removes: [String],
        for topicKey: TopicKey,
        hubID: String
    ) {
        var partition = partitions[hubID] ?? CachedDomainPartition()
        var current = partition.topicItems[topicKey] ?? []
        let removeSet = Set(removes)
        current.removeAll { removeSet.contains($0.itemID) }
        for item in upserts {
            if let index = current.firstIndex(where: { $0.itemID == item.itemID }) {
                current[index] = item
            } else {
                current.append(item)
            }
        }
        partition.topicItems[topicKey] = current.sorted { $0.sortOrder < $1.sortOrder }
        partitions[hubID] = partition
    }

    public func saveTopicValue(_ value: JSONValue, for topicKey: TopicKey, hubID: String) {
        var partition = partitions[hubID] ?? CachedDomainPartition()
        partition.topicValues[topicKey] = value
        partitions[hubID] = partition
    }

    public func saveSessionSnapshot(_ snapshot: SessionSnapshot, hubID: String) {
        var partition = partitions[hubID] ?? CachedDomainPartition()
        partition.sessionSnapshots[snapshot.session.id] = snapshot
        partitions[hubID] = partition
    }

    public func removeSessionSnapshot(sessionID: String, hubID: String) {
        guard var partition = partitions[hubID] else { return }
        partition.sessionSnapshots.removeValue(forKey: sessionID)
        partitions[hubID] = partition
    }

    public func clear(hubID: String) {
        partitions[hubID] = nil
    }
}

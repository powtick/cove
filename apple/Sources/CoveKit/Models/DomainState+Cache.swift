import AgentBridgeKit
import Foundation

extension DomainModel {
    /// Persists a typed `_cove/changed` event into ``DomainCacheStore`` for this hub.
    public func persist(
        _ change: ChangedParams,
        to cache: any DomainCacheStore
    ) async throws {
        guard let key = change.topicKey, let cursor = change.cursor else {
            return
        }

        if key.topic.supportsReplay {
            try await cache.saveCursor(cursor, for: key, hubID: id)
        }

        switch change {
        case .sessions(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.summary.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .devices(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .worktrees(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .services(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .tasks(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .sessionTopics(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .inbox(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .plugins(let payload):
            try await persistListDelta(
                upserts: payload.upserts,
                idOf: { $0.id },
                removes: payload.removes,
                key: key,
                cache: cache
            )
        case .domain(let payload):
            if let encoded = try? JSONValue(encoding: payload.value) {
                try await cache.saveTopicValue(encoded, for: key, hubID: id)
            }
        case .deviceResources, .taskRuns, .pluginEvents, .unknown:
            break
        }
    }

    private func persistListDelta<T: Encodable>(
        upserts: [T]?,
        idOf: (T) -> String,
        removes: [String]?,
        key: TopicKey,
        cache: any DomainCacheStore
    ) async throws {
        let encodedUpserts = (upserts ?? []).enumerated().compactMap { index, item -> CachedTopicItem? in
            guard let payload = try? JSONValue(encoding: item) else { return nil }
            return CachedTopicItem(itemID: idOf(item), sortOrder: index, payload: payload)
        }
        try await cache.upsertTopicItems(
            encodedUpserts,
            removes: removes ?? [],
            for: key,
            hubID: id
        )
    }

    func decodeItems<T: Decodable>(_ items: [CachedTopicItem]) -> [String: T] {
        var result: [String: T] = [:]
        result.reserveCapacity(items.count)
        for item in items {
            if let decoded = try? item.payload.decode(as: T.self) {
                result[item.itemID] = decoded
            }
        }
        return result
    }
}

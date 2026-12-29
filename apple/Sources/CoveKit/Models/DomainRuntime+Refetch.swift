import AgentBridgeKit
import Foundation

struct TopicRefetchEpochChangedError: Error {}
struct HubIdentityMismatchError: Error {}

extension DomainRuntime {
    func fetchAndReplaceTopic(_ key: TopicKey) async throws -> Cursor? {
        switch key.topic {
        case .sessions:
            let (active, activeCursor) = try await fetchSessionPages(archived: false)
            let (archived, archivedCursor) = try await fetchSessionPages(archived: true)
            if let a = activeCursor, let b = archivedCursor, a.epoch != b.epoch {
                throw TopicRefetchEpochChangedError()
            }
            let baseline = activeCursor ?? archivedCursor
            let all = deduplicatedKeepingLatest(active + archived, idOf: { $0.summary.id })
            model.replaceSessions(all, cursor: baseline)
            try await persistReplacedItems(all, idOf: { $0.summary.id }, cursor: baseline, for: key)
            return baseline

        case .devices:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.deviceList,
                    DeviceListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceDevices(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .worktrees:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.worktreeList,
                    WorktreeListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceWorkspaces(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .domain:
            let res = try await client.call(CoveOps.domainGet, Empty(), timeoutMs: refetchTimeoutMs)
            try Task.checkCancellation()
            guard res.domain.hubID == model.id else { throw HubIdentityMismatchError() }
            // A resumed watch can deliver a newer address list before this read returns.
            if let current = model.cursors[key], current.epoch == res.cursor.epoch, current.seq > res.cursor.seq {
                return current
            }
            model.replaceDomain(res.domain, cursor: res.cursor)
            await syncHubMetadata(res.domain)
            if let cache {
                try await cache.saveCursor(res.cursor, for: key, hubID: model.id)
                if let encoded = try? JSONValue(encoding: res.domain) {
                    try await cache.saveTopicValue(encoded, for: key, hubID: model.id)
                }
            }
            return res.cursor

        case .services:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.providerList,
                    ProviderListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceServices(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .tasks:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.taskList,
                    TaskListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceTasks(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .taskRuns:
            guard let taskID = key.key else { return nil }
            let (_, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.taskRuns,
                    TaskRunsParams(task: taskID, after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            return cursor

        case .plugins:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.pluginList,
                    PluginListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.plugins.replace(items)
            if let cursor { model.cursors[key] = cursor }
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .sessionTopics:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.topicList,
                    TopicListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceTopics(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .inbox:
            let (rawItems, cursor) = try await fetchAllPages { after in
                let res = try await client.call(
                    CoveOps.inboxList,
                    InboxListParams(after: after, limit: 200),
                    timeoutMs: refetchTimeoutMs
                )
                return (res.items, res.next, res.cursor)
            }
            let items = deduplicatedKeepingLatest(rawItems, idOf: { $0.id })
            model.replaceInbox(items, cursor: cursor)
            try await persistReplacedItems(items, idOf: { $0.id }, cursor: cursor, for: key)
            return cursor

        case .pluginEvents:
            // The detail page reads its events itself, a page at a time.
            return nil

        case .deviceResources:
            await client.watch([(key: key, after: nil, live: nil)])
            return nil
        }
    }

    private func fetchSessionPages(archived: Bool) async throws -> ([CoveSession], Cursor?) {
        var collected: [CoveSession] = []
        var firstCursor: Cursor?
        var nextToken: String?
        while true {
            let page = try await client.call(
                CoveOps.sessionList,
                SessionListParams(archived: archived, after: nextToken, limit: 200),
                timeoutMs: refetchTimeoutMs
            )
            if let existing = firstCursor, let current = page.cursor, existing.epoch != current.epoch {
                throw TopicRefetchEpochChangedError()
            }
            if firstCursor == nil {
                firstCursor = page.cursor
            }
            collected.append(contentsOf: page.items)
            guard let next = page.next, !next.isEmpty else { break }
            nextToken = next
        }
        return (collected, firstCursor)
    }

    private func fetchAllPages<Item>(
        fetch: (String?) async throws -> (items: [Item], next: String?, cursor: Cursor)
    ) async throws -> ([Item], Cursor?) {
        var collected: [Item] = []
        var firstCursor: Cursor?
        var nextToken: String?
        while true {
            let page = try await fetch(nextToken)
            if let existing = firstCursor, existing.epoch != page.cursor.epoch {
                throw TopicRefetchEpochChangedError()
            }
            if firstCursor == nil {
                firstCursor = page.cursor
            }
            collected.append(contentsOf: page.items)
            guard let next = page.next, !next.isEmpty else { break }
            nextToken = next
        }
        return (collected, firstCursor)
    }

    private func deduplicatedKeepingLatest<Item>(_ items: [Item], idOf: (Item) -> String) -> [Item] {
        var lastIndexByID: [String: Int] = [:]
        lastIndexByID.reserveCapacity(items.count)
        for (index, item) in items.enumerated() {
            lastIndexByID[idOf(item)] = index
        }
        var result: [Item] = []
        result.reserveCapacity(lastIndexByID.count)
        for (index, item) in items.enumerated() where lastIndexByID[idOf(item)] == index {
            result.append(item)
        }
        return result
    }

    private func persistReplacedItems<Item: Encodable>(
        _ items: [Item],
        idOf: (Item) -> String,
        cursor: Cursor?,
        for key: TopicKey
    ) async throws {
        guard let cache else { return }
        let cached = items.enumerated().compactMap { index, item -> CachedTopicItem? in
            guard let payload = try? JSONValue(encoding: item) else { return nil }
            return CachedTopicItem(itemID: idOf(item), sortOrder: index, payload: payload)
        }
        try await cache.replaceTopicItems(cached, for: key, hubID: model.id)
        if let cursor {
            try await cache.saveCursor(cursor, for: key, hubID: model.id)
        }
    }
}

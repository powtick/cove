import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// In-memory `DomainCacheStore` wrapper that can deterministically suspend `upsertTopicItems`
/// on a chosen topic key to reproduce the buffer-drain window without real wall-clock sleeps.
private actor BlockingDomainCacheStore: DomainCacheStore {
    private let inner = InMemoryDomainCacheStore()
    private var armedTopic: TopicKey?
    private var enteredWaiter: CheckedContinuation<Void, Never>?
    private var releaseWaiter: CheckedContinuation<Void, Never>?
    private var didEnter = false

    func armBlockOnUpsert(for topic: TopicKey) {
        armedTopic = topic
        didEnter = false
    }

    func waitUntilUpsertBlocked() async {
        if didEnter { return }
        await withCheckedContinuation { continuation in
            enteredWaiter = continuation
        }
    }

    func releaseBlockedUpsert() {
        releaseWaiter?.resume()
        releaseWaiter = nil
    }

    func loadPartition(hubID: String) async throws -> CachedDomainPartition {
        await inner.loadPartition(hubID: hubID)
    }

    func saveCursor(_ cursor: Cursor, for topic: TopicKey, hubID: String) async throws {
        await inner.saveCursor(cursor, for: topic, hubID: hubID)
    }

    func replaceTopicItems(_ items: [CachedTopicItem], for topic: TopicKey, hubID: String)
        async throws
    {
        await inner.replaceTopicItems(items, for: topic, hubID: hubID)
    }

    func upsertTopicItems(
        _ upserts: [CachedTopicItem],
        removes removedIDs: [String],
        for topic: TopicKey,
        hubID: String
    ) async throws {
        if armedTopic == topic {
            armedTopic = nil
            didEnter = true
            enteredWaiter?.resume()
            enteredWaiter = nil
            await withCheckedContinuation { continuation in
                releaseWaiter = continuation
            }
        }
        await inner.upsertTopicItems(upserts, removes: removedIDs, for: topic, hubID: hubID)
    }

    func saveTopicValue(_ value: JSONValue, for topic: TopicKey, hubID: String) async throws {
        await inner.saveTopicValue(value, for: topic, hubID: hubID)
    }

    func saveSessionSnapshot(_ snapshot: SessionSnapshot, hubID: String) async throws {
        await inner.saveSessionSnapshot(snapshot, hubID: hubID)
    }

    func removeSessionSnapshot(sessionID: String, hubID: String) async throws {
        await inner.removeSessionSnapshot(sessionID: sessionID, hubID: hubID)
    }

    func clear(hubID: String) async throws {
        await inner.clear(hubID: hubID)
    }
}

@Suite("MockHub Reset, Refetch & Retry Hardening")
struct MockHubResetAndRetryTests {

    /// Must-fix #1: A session moving from active to archived between the two `_cove/session/list`
    /// pages during reset refetch appears in both pages and must merge latest without crashing.
    @MainActor
    @Test func duplicateIDAcrossActiveAndArchivedPagesMergesLatestWithoutCrash() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let cache = InMemoryDomainCacheStore()
        let store = DomainStore(credentials: InMemoryCredentialStore(), cache: cache, configStore: .inMemory())
        try await store.upsert(record, credential: DomainCredential(token: "cvc_dup"))

        let conn = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn])
        let model = DomainModel(record: record)
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_dup"),
            domainStore: store,
            cache: cache,
            clientVersion: "0.2.0",
            transport: transport,
            refetchTimeoutMs: 0
        )

        let movingSession = try #require(fixture.sessions.first)
        let secondSession = try #require(fixture.sessions.dropFirst().first)
        var archivedCopy = movingSession
        archivedCopy.archivedAt = Timestamp(rawValue: "2026-12-07T03:00:00.000Z")
        archivedCopy.summary.archivedAt = archivedCopy.archivedAt

        model.replaceSessions([movingSession], cursor: Cursor(epoch: 1, seq: 9))
        await runtime.client.updateTopicCursor(Cursor(epoch: 1, seq: 9), for: TopicKey(topic: .sessions))

        await runtime.client.connectOnce()
        try await conn.completeHandshake(fixture: fixture)

        let watchReq = try await conn.nextRequest()
        #expect(watchReq.method == CoveOps.watch.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: watchReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 2, seq: 5), reset: true)
                    ])
                )
            )
        )

        let activeReq = try await conn.nextRequest()
        #expect(activeReq.method == CoveOps.sessionList.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: activeReq.id,
                    encodable: SessionListResult(
                        items: [movingSession, secondSession],
                        next: nil,
                        cursor: Cursor(epoch: 2, seq: 5)
                    )
                )
            )
        )

        // Between active and archived pages, another client archives `movingSession` (`{2, 6}`).
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 6), upserts: [archivedCopy]))
                )
            )
        )

        // Archived page ALSO contains `movingSession` (duplicate ID across active + archived pages).
        let archivedReq = try await conn.nextRequest()
        #expect(archivedReq.method == CoveOps.sessionList.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: archivedReq.id,
                    encodable: SessionListResult(items: [archivedCopy], next: nil, cursor: Cursor(epoch: 2, seq: 6))
                )
            )
        )

        await runtime.waitForPendingRefetches()

        #expect(model.sessions.count == 2)
        #expect(model.sessions[movingSession.summary.id]?.archivedAt == archivedCopy.archivedAt)
        #expect(model.cursors[TopicKey(topic: .sessions)] == Cursor(epoch: 2, seq: 6))
        let partition = await cache.loadPartition(hubID: record.id)
        #expect(partition.topicItems[TopicKey(topic: .sessions)]?.count == 2)
        #expect(partition.cursors[TopicKey(topic: .sessions)] == Cursor(epoch: 2, seq: 6))
        await runtime.client.disconnect()
    }

    /// Must-fix #2a: Reset refetch does NOT clear in-memory cached items up front; if connection drops
    /// mid-refetch, cached items remain intact and reconnect re-triggers a fresh refetch automatically.
    @MainActor
    @Test func resetKeepsCachedItemsOnDisconnectAndRefetchesOnReconnect() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let cache = InMemoryDomainCacheStore()
        let store = DomainStore(credentials: InMemoryCredentialStore(), cache: cache, configStore: .inMemory())
        try await store.upsert(record, credential: DomainCredential(token: "cvc_drop"))

        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let model = DomainModel(record: record)
        let recorder = RuntimeEventRecorder()
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_drop"),
            domainStore: store,
            cache: cache,
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            liveness: ConnectionLivenessPolicy(pingIntervalMs: 0),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            refetchTimeoutMs: 0,
            onEvent: { event in Task { await recorder.record(event) } }
        )

        let seeded = Array(fixture.sessions.prefix(3))
        let sessionsKey = TopicKey(topic: .sessions)
        let oldCursor = Cursor(epoch: 1, seq: 9)
        model.replaceSessions(seeded, cursor: oldCursor)
        let cachedItems = seeded.enumerated().compactMap { idx, item -> CachedTopicItem? in
            (try? JSONValue(encoding: item)).map {
                CachedTopicItem(itemID: item.summary.id, sortOrder: idx, payload: $0)
            }
        }
        await cache.replaceTopicItems(
            cachedItems, for: sessionsKey, hubID: record.id)
        await cache.saveCursor(oldCursor, for: sessionsKey, hubID: record.id)
        await runtime.client.updateTopicCursor(oldCursor, for: sessionsKey)

        await runtime.client.start()
        try await conn1.completeHandshake(fixture: fixture)
        let watchReq1 = try await conn1.nextRequest()
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: watchReq1.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 2, seq: 5), reset: true)
                    ])
                )
            )
        )

        // Wait until `_cove/session/list` is sent; model MUST still display the 3 cached items!
        let listReq1 = try await conn1.nextRequest()
        #expect(listReq1.method == CoveOps.sessionList.name)
        #expect(model.sessions.count == 3)
        #expect(model.cursors[sessionsKey] == oldCursor)

        // Wi-Fi drops before list response arrives.
        conn1.yield(.closed(.network("wifi lost")))
        conn1.finish()
        await runtime.waitForPendingRefetches()
        _ = await delayGate.waitForDelayCall(count: 1)

        // Offline UI still sees all 3 cached sessions; cache cursor is still `{1, 9}`.
        #expect(model.sessions.count == 3)
        #expect(model.cursors[sessionsKey] == oldCursor)
        let offlinePart = await cache.loadPartition(hubID: record.id)
        #expect(offlinePart.cursors[sessionsKey] == oldCursor)
        #expect(offlinePart.topicItems[sessionsKey]?.count == 3)

        // Reconnect: watch sends `after: nil` and preserved `needsReset` triggers fresh refetch.
        await delayGate.resumeNext()
        await transport.waitForDialCount(2)
        try await conn2.completeHandshake(fixture: fixture)
        let watchReq2 = try await conn2.nextRequest()
        let watchParams2 = try #require(watchReq2.params).decode(as: WatchParams.self)
        #expect(watchParams2.subscriptions.first?.after == nil)
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: watchReq2.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 2, seq: 8), reset: false)
                    ])
                )
            )
        )

        let fresh = Array(fixture.sessions.prefix(1))
        let listReq2Active = try await conn2.nextRequest()
        #expect(listReq2Active.method == CoveOps.sessionList.name)
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: listReq2Active.id,
                    encodable: SessionListResult(items: fresh, next: nil, cursor: Cursor(epoch: 2, seq: 8))
                )
            )
        )
        let listReq2Archived = try await conn2.nextRequest()
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: listReq2Archived.id,
                    encodable: SessionListResult(items: [], next: nil, cursor: Cursor(epoch: 2, seq: 8))
                )
            )
        )

        await runtime.waitForPendingRefetches()
        #expect(model.sessions.count == 1)
        #expect(model.cursors[sessionsKey] == Cursor(epoch: 2, seq: 8))
        await runtime.client.disconnect()
    }

    /// Must-fix #2b: When `_cove/session/list` fails with an RPC error while still connected,
    /// old items & cache stay intact, subsequent deltas stay buffered (never advancing cache cursor
    /// into the new epoch with stale items), and backoff retry succeeds cleanly.
    @MainActor
    @Test func resetRPCErrorWhileConnectedBuffersDeltasKeepsCacheAndRetriesWithBackoff() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let cache = InMemoryDomainCacheStore()
        let store = DomainStore(credentials: InMemoryCredentialStore(), cache: cache, configStore: .inMemory())
        try await store.upsert(record, credential: DomainCredential(token: "cvc_rpcerr"))

        let conn = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn])
        let delayGate = ControllableDelayGate()
        let model = DomainModel(record: record)
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_rpcerr"),
            domainStore: store,
            cache: cache,
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            liveness: ConnectionLivenessPolicy(pingIntervalMs: 0),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            refetchTimeoutMs: 0
        )

        let sessionsKey = TopicKey(topic: .sessions)
        let oldCursor = Cursor(epoch: 1, seq: 9)
        var oldA = try #require(fixture.sessions.first)
        oldA.summary.id = "stale-a"
        var oldB = oldA
        oldB.summary.id = "stale-b"
        var oldC = oldA
        oldC.summary.id = "stale-c"
        let oldList = [oldA, oldB, oldC]

        model.replaceSessions(oldList, cursor: oldCursor)
        let cachedOld = oldList.enumerated().compactMap { idx, item -> CachedTopicItem? in
            (try? JSONValue(encoding: item)).map {
                CachedTopicItem(itemID: item.summary.id, sortOrder: idx, payload: $0)
            }
        }
        await cache.replaceTopicItems(cachedOld, for: sessionsKey, hubID: record.id)
        await cache.saveCursor(oldCursor, for: sessionsKey, hubID: record.id)
        await runtime.client.updateTopicCursor(oldCursor, for: sessionsKey)

        await runtime.client.start()
        try await conn.completeHandshake(fixture: fixture)

        let watchReq = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: watchReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 2, seq: 5), reset: true)
                    ])
                )
            )
        )

        // First `_cove/session/list` fails with RPC `db_busy` while connection remains open.
        let listReq1 = try await conn.nextRequest()
        conn.yield(
            .binary(
                WireFrameCodec.rpcError(
                    id: listReq1.id,
                    code: -32_009,
                    message: "Database busy",
                    data: .object(["name": .string("db_busy"), "retryable": .bool(true)])
                )
            )
        )

        await runtime.waitForPendingRefetches()
        let retryDelays = await delayGate.waitForDelayCall(count: 1)
        #expect(retryDelays == [500])

        // While waiting to retry, hub pushes `{2, 6}`: MUST be buffered, NOT applied to model/cache!
        let deltaSession = try #require(fixture.sessions.dropFirst(2).first)
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 6), upserts: [deltaSession]))
                )
            )
        )

        // Sync barrier so `{2, 6}` has been completely processed by DomainClient.
        let barrierTask = Task { try await runtime.client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let barrierReq = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: barrierReq.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 2, seq: 1))
                )
            )
        )
        _ = try await barrierTask.value

        #expect(model.connectionState == .connected)
        #expect(Set(model.sessions.keys) == ["stale-a", "stale-b", "stale-c"])
        #expect(model.cursors[sessionsKey] == oldCursor)
        let partBeforeRetry = await cache.loadPartition(hubID: record.id)
        #expect(partBeforeRetry.cursors[sessionsKey] == oldCursor)
        #expect(Set(partBeforeRetry.topicItems[sessionsKey]?.map(\.itemID) ?? []) == ["stale-a", "stale-b", "stale-c"])

        // Release backoff retry: fresh list `{2, 5}` arrives and drains buffered `{2, 6}` cleanly.
        await delayGate.resumeNext()
        let freshActive = Array(fixture.sessions.prefix(2))
        let listReq2Active = try await conn.nextRequest()
        #expect(listReq2Active.method == CoveOps.sessionList.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: listReq2Active.id,
                    encodable: SessionListResult(items: freshActive, next: nil, cursor: Cursor(epoch: 2, seq: 5))
                )
            )
        )
        let listReq2Archived = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: listReq2Archived.id,
                    encodable: SessionListResult(items: [], next: nil, cursor: Cursor(epoch: 2, seq: 5))
                )
            )
        )

        await runtime.waitForPendingRefetches()

        let expectedIDs = Set([freshActive[0].summary.id, freshActive[1].summary.id, deltaSession.summary.id])
        #expect(Set(model.sessions.keys) == expectedIDs)
        #expect(model.cursors[sessionsKey] == Cursor(epoch: 2, seq: 6))
        let partAfterRetry = await cache.loadPartition(hubID: record.id)
        #expect(partAfterRetry.cursors[sessionsKey] == Cursor(epoch: 2, seq: 6))
        #expect(Set(partAfterRetry.topicItems[sessionsKey]?.map(\.itemID) ?? []) == expectedIDs)
        await runtime.client.disconnect()
    }

    /// Must-fix #3: While draining buffered `{2, 6}` (suspended on SQLite write), the next sequential
    /// change `{2, 7}` arrives from the hub and MUST NOT trigger a spurious gap or second list refetch.
    @MainActor
    @Test func drainWindowSequentialDeltaDoesNotTriggerSpuriousGapOrRefetch() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let blockingCache = BlockingDomainCacheStore()
        let store = DomainStore(
            credentials: InMemoryCredentialStore(),
            cache: blockingCache,
            configStore: .inMemory()
        )
        try await store.upsert(record, credential: DomainCredential(token: "cvc_drain"))

        let conn = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn])
        let model = DomainModel(record: record)
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_drain"),
            domainStore: store,
            cache: blockingCache,
            clientVersion: "0.2.0",
            transport: transport,
            refetchTimeoutMs: 0
        )

        let sessionsKey = TopicKey(topic: .sessions)
        await runtime.client.updateTopicCursor(Cursor(epoch: 1, seq: 9), for: sessionsKey)
        await runtime.client.start()
        try await conn.completeHandshake(fixture: fixture)

        let watchReq = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: watchReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 2, seq: 5), reset: true)
                    ])
                )
            )
        )

        let activeReq = try await conn.nextRequest()
        let baseSessions = Array(fixture.sessions.prefix(2))
        var delta6 = try #require(fixture.sessions.dropFirst(2).first)
        delta6.summary.title = "Delta 6"
        var delta7 = delta6
        delta7.summary.title = "Delta 7"

        // Buffer `{2, 6}` while list fetch is in flight.
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 6), upserts: [delta6]))
                )
            )
        )

        // Arm cache block so draining `{2, 6}` suspends inside `upsertTopicItems`.
        await blockingCache.armBlockOnUpsert(for: sessionsKey)

        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: activeReq.id,
                    encodable: SessionListResult(items: baseSessions, next: nil, cursor: Cursor(epoch: 2, seq: 5))
                )
            )
        )
        let archivedReq = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: archivedReq.id,
                    encodable: SessionListResult(items: [], next: nil, cursor: Cursor(epoch: 2, seq: 5))
                )
            )
        )

        // Wait until drain is actively suspended writing `{2, 6}` to cache.
        await blockingCache.waitUntilUpsertBlocked()

        // Hub pushes sequential `{2, 7}` right inside the drain window!
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 7), upserts: [delta7]))
                )
            )
        )

        // Issue a barrier request on `conn`: the VERY NEXT request sent on the wire MUST be
        // `_cove/domain/get`, proving NO spurious `_cove/session/list` refetch was triggered!
        let barrierTask = Task { try await runtime.client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let nextWireReq = try await conn.nextRequest()
        #expect(nextWireReq.method == CoveOps.domainGet.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: nextWireReq.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 2, seq: 1))
                )
            )
        )
        _ = try await barrierTask.value
        #expect(await runtime.client.topicCursor(for: sessionsKey) == Cursor(epoch: 2, seq: 7))

        // Unblock cache write for `{2, 6}` and verify `{2, 7}` applies cleanly in order.
        await blockingCache.releaseBlockedUpsert()
        await runtime.waitForPendingRefetches()

        #expect(model.sessions[delta7.summary.id]?.summary.title == "Delta 7")
        #expect(model.cursors[sessionsKey] == Cursor(epoch: 2, seq: 7))
        let finalPart = try await blockingCache.loadPartition(hubID: record.id)
        #expect(finalPart.cursors[sessionsKey] == Cursor(epoch: 2, seq: 7))
        await runtime.client.disconnect()
    }
}

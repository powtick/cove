import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("MockHub Replay & Lifecycle")
struct MockHubLifecycleTests {

    @MainActor
    @Test func reconnectWatchReplayAppliesPostReplyDeltas() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let credStore = InMemoryCredentialStore()
        let cache = InMemoryDomainCacheStore()
        let store = DomainStore(credentials: credStore, cache: cache, configStore: .inMemory())
        try await store.upsert(record, credential: DomainCredential(token: "cvc_replay"))

        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let model = DomainModel(record: record)
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_replay"),
            domainStore: store,
            cache: cache,
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) }
        )

        // Seed initial session list at cursor {1, 10} before connecting.
        let initialSession = try #require(fixture.sessions.first)
        var archivedUpdate = initialSession
        archivedUpdate.summary.archivedAt = Timestamp(rawValue: "2026-12-07T02:05:00.000Z")
        let newSession = try #require(fixture.sessions.dropFirst().first)

        model.replaceSessions([initialSession], cursor: Cursor(epoch: 1, seq: 10))
        await runtime.client.updateTopicCursor(Cursor(epoch: 1, seq: 10), for: TopicKey(topic: .sessions))

        // First connection opens, handshakes, and automatically sends `_cove/watch { sessions, after: {1, 10} }`.
        await runtime.client.connectOnce()
        try await conn1.completeHandshake(fixture: fixture)
        let initialWatchReq = try await conn1.nextRequest()
        #expect(initialWatchReq.method == CoveOps.watch.name)
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: initialWatchReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 1, seq: 10), reset: false)
                    ])
                )
            )
        )

        // Simulate disconnect during which seq 11 (archive) and seq 12 (new session) occurred.
        conn1.yield(.closed(.network("dropped")))
        conn1.finish()

        // Reconnect: DomainClient automatically sends `_cove/watch { sessions, after: {1, 10} }`.
        await runtime.client.connectOnce()
        try await conn2.completeHandshake(fixture: fixture)
        let resubReq = try await conn2.nextRequest()
        #expect(resubReq.method == CoveOps.watch.name)
        let watchParams = try #require(resubReq.params).decode(as: WatchParams.self)
        #expect(watchParams.subscriptions.first?.after == Cursor(epoch: 1, seq: 10))

        // Exact mock-hub frame order (`tools/mock-hub/src/cove.ts:188-236`):
        // 1) Reply with current stream cursor `{1, 12}` and `reset: false` FIRST.
        // 2) Replay `_cove/changed` seq 11 and seq 12 AFTER the reply.
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: resubReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .sessions, cursor: Cursor(epoch: 1, seq: 12), reset: false)
                    ])
                )
            )
        )
        conn2.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 1, seq: 11), upserts: [archivedUpdate]))
                )
            )
        )
        conn2.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 1, seq: 12), upserts: [newSession]))
                )
            )
        )
        // Duplicate seq 12 must be ignored cleanly.
        conn2.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 1, seq: 12), upserts: [newSession]))
                )
            )
        )

        // Sync barrier: issue a quick typed call so all prior frames have been processed in order.
        let domainCall = Task {
            try await runtime.client.call(CoveOps.domainGet, Empty(), timeoutMs: 0)
        }
        let domainReq = try await conn2.nextRequest()
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: domainReq.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                )
            )
        )
        _ = try await domainCall.value

        #expect(model.sessions[initialSession.summary.id]?.summary.archivedAt == archivedUpdate.summary.archivedAt)
        #expect(model.sessions[newSession.summary.id]?.summary.title == newSession.summary.title)
        #expect(model.cursors[TopicKey(topic: .sessions)] == Cursor(epoch: 1, seq: 12))
        #expect(await runtime.client.topicCursor(for: TopicKey(topic: .sessions)) == Cursor(epoch: 1, seq: 12))

        let partition = await cache.loadPartition(hubID: record.id)
        #expect(partition.cursors[TopicKey(topic: .sessions)] == Cursor(epoch: 1, seq: 12))
        #expect(partition.topicItems[TopicKey(topic: .sessions)]?.count == 2)
        await runtime.client.disconnect()
    }

    @Test func freshKeyedWatchStartsAtReplyCursorAndUnwatchPreventsZombieSubscriptions() throws {
        var tracker = TopicWatchTracker()
        let secondKey = TopicKey(topic: .taskRuns, key: "task-2")
        let firstKey = TopicKey(topic: .taskRuns, key: "task-1")
        _ = tracker.register(secondKey, after: nil)
        _ = tracker.register(firstKey, after: nil)

        // Subscribed without `after`: changes start after the reply's cursor.
        let resets = tracker.applyWatchResult(
            WatchResult(subscriptions: [
                WatchResult.Subscription(
                    topic: .taskRuns, key: "task-2", cursor: Cursor(epoch: 1, seq: 0), reset: false),
                WatchResult.Subscription(
                    topic: .taskRuns, key: "task-1", cursor: Cursor(epoch: 1, seq: 0), reset: false),
            ])
        )
        #expect(resets.isEmpty)
        #expect(tracker.cursor(for: secondKey) == Cursor(epoch: 1, seq: 0))
        #expect(tracker.cursor(for: firstKey) == Cursor(epoch: 1, seq: 0))

        // The next change applies; its duplicate is dropped.
        let next = ChangedParams.taskRuns(
            ChangedParams.TaskRuns(cursor: Cursor(epoch: 1, seq: 1), key: "task-2", upserts: [])
        )
        #expect(tracker.receive(next) == .apply(next))
        #expect(tracker.receive(next) == .duplicate)

        // Unwatch drops the subscription; a late in-flight change must NOT re-register it.
        _ = tracker.unregister([secondKey])
        let late = ChangedParams.taskRuns(
            ChangedParams.TaskRuns(cursor: Cursor(epoch: 1, seq: 2), key: "task-2", upserts: [])
        )
        #expect(tracker.receive(late) == .ignoredUnknown)
        #expect(!tracker.isWatched(secondKey))
        #expect(tracker.resubscribeParams().subscriptions.map(\.topic) == [.taskRuns])
    }

    @MainActor
    @Test func watchResetAndSequenceGapRefetchTopicAndDrainBufferedDeltas() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let credStore = InMemoryCredentialStore()
        let cache = InMemoryDomainCacheStore()
        let store = DomainStore(credentials: credStore, cache: cache, configStore: .inMemory())
        try await store.upsert(record, credential: DomainCredential(token: "cvc_reset"))

        let conn = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn])
        let delayGate = ControllableDelayGate()
        let model = DomainModel(record: record)
        let runtime = DomainRuntime(
            model: model,
            credential: DomainCredential(token: "cvc_reset"),
            domainStore: store,
            cache: cache,
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            refetchTimeoutMs: 0
        )

        // Seed stale local session from epoch 1 that no longer exists after hub restart (epoch 2).
        var staleSession = try #require(fixture.sessions.first)
        staleSession.summary.id = "stale-session-from-epoch-1"
        model.replaceSessions([staleSession], cursor: Cursor(epoch: 1, seq: 9))
        await runtime.client.updateTopicCursor(Cursor(epoch: 1, seq: 9), for: TopicKey(topic: .sessions))

        await runtime.client.connectOnce()
        try await conn.completeHandshake(fixture: fixture)

        // DomainClient automatically re-watches `sessions` from the cached cursor `{1, 9}`.
        let watchReq = try await conn.nextRequest()
        #expect(watchReq.method == CoveOps.watch.name)

        // Hub responds `reset: true` (epoch moved to 2).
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

        // DomainRuntime automatically calls `_cove/session/list` (active first, then archived).
        let activeListReq = try await conn.nextRequest()
        #expect(activeListReq.method == CoveOps.sessionList.name)
        let activeParams = try #require(activeListReq.params).decode(as: SessionListParams.self)
        #expect(activeParams.archived == false)

        // While the list RPC is still in flight, two changes arrive:
        // - `{2, 5}` is already included in the list snapshot (must be dropped on drain).
        // - `{2, 6}` is newer than the list snapshot (must be applied on drain).
        let freshActive = Array(fixture.sessions.prefix(2))
        let deltaSession = try #require(fixture.sessions.dropFirst(2).first)
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 5), upserts: [freshActive[0]]))
                )
            )
        )
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .sessions(ChangedParams.Sessions(cursor: Cursor(epoch: 2, seq: 6), upserts: [deltaSession]))
                )
            )
        )

        // Answer active list with baseline cursor `{2, 5}`, then archived list.
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: activeListReq.id,
                    encodable: SessionListResult(items: freshActive, next: nil, cursor: Cursor(epoch: 2, seq: 5))
                )
            )
        )
        let archivedListReq = try await conn.nextRequest()
        #expect(archivedListReq.method == CoveOps.sessionList.name)
        let archivedParams = try #require(archivedListReq.params).decode(as: SessionListParams.self)
        #expect(archivedParams.archived == true)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: archivedListReq.id,
                    encodable: SessionListResult(items: [], next: nil, cursor: nil)
                )
            )
        )

        await runtime.waitForPendingRefetches()

        // Stale session is gone; fresh list + buffered `{2, 6}` delta are applied; cursor is `{2, 6}`.
        #expect(model.sessions["stale-session-from-epoch-1"] == nil)
        #expect(model.sessions[freshActive[0].summary.id] != nil)
        #expect(model.sessions[freshActive[1].summary.id] != nil)
        #expect(model.sessions[deltaSession.summary.id] != nil)
        #expect(model.cursors[TopicKey(topic: .sessions)] == Cursor(epoch: 2, seq: 6))
        #expect(await runtime.client.topicCursor(for: TopicKey(topic: .sessions)) == Cursor(epoch: 2, seq: 6))

        // Now verify sequence gap on `devices` also triggers automatic `_cove/device/list` refetch.
        await runtime.client.watch([(key: TopicKey(topic: .devices), after: nil, live: nil)])
        let devWatchReq = try await conn.nextRequest()
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: devWatchReq.id,
                    encodable: WatchResult(subscriptions: [
                        WatchResult.Subscription(topic: .devices, cursor: Cursor(epoch: 2, seq: 1), reset: false)
                    ])
                )
            )
        )
        // Jump straight to seq 4 -> gap -> `.topicNeedsReset(.devices)` -> automatic `_cove/device/list`.
        conn.yield(
            .binary(
                try WireFrameCodec.changedNotification(
                    .devices(ChangedParams.Devices(cursor: Cursor(epoch: 2, seq: 4), upserts: []))
                )
            )
        )
        let devListReq = try await conn.nextRequest()
        #expect(devListReq.method == CoveOps.deviceList.name)
        conn.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: devListReq.id,
                    encodable: DeviceListResult(items: fixture.devices, next: nil, cursor: Cursor(epoch: 2, seq: 4))
                )
            )
        )
        await runtime.waitForPendingRefetches()
        #expect(model.devices.count == fixture.devices.count)
        #expect(model.cursors[TopicKey(topic: .devices)] == Cursor(epoch: 2, seq: 4))
        await runtime.client.disconnect()
    }

    @Test func abpSessionCursorsAndSnapshotsSurviveDisconnectForSessionSubscribeReplay() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let (sessionID, snapshot) = try #require(fixture.abpSnapshots.first)

        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_abp"),
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            onEvent: { await recorder.record($0) }
        )

        // First connection: subscribe to real fixture session and receive full snapshot.
        await client.connectOnce()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)

        await client.sendABPCommand(.sessionSubscribe(SubscribeParams(session: sessionID)))
        let subReq1 = try await conn1.nextRequest()
        #expect(subReq1.method == "session/subscribe")
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: subReq1.id,
                    encodable: SubscribeResult.snapshot(SubscribeResult.Snapshot(snapshot: snapshot))
                )
            )
        )

        // Barrier to make sure subscribe result has been applied.
        let barrier1 = Task { try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let barrierReq1 = try await conn1.nextRequest()
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: barrierReq1.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                )
            )
        )
        _ = try await barrier1.value
        #expect(await client.sessionCursor(for: sessionID) == snapshot.cursor)

        // Drop connection 1: ABP snapshot and cursor MUST survive disconnect!
        conn1.yield(.closed(.network("wifi switched")))
        conn1.finish()
        await recorder.waitForState(.reconnecting(attempt: 0, delayMs: 0, lastFailure: .network("wifi switched")))
        #expect(await client.sessionCursor(for: sessionID) == snapshot.cursor)
        #expect(await client.sessionSnapshot(for: sessionID)?.session.id == sessionID)

        // Reconnect and resume with `session/subscribe { after: preservedCursor }`.
        await recorder.resetStates()
        await client.connectOnce()
        try await conn2.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        let savedCursor = try #require(await client.sessionCursor(for: sessionID))
        await client.sendABPCommand(.sessionSubscribe(SubscribeParams(session: sessionID, after: savedCursor)))
        let subReq2 = try await conn2.nextRequest()
        #expect(subReq2.method == "session/subscribe")
        let subParams2 = try #require(subReq2.params).decode(as: SubscribeParams.self)
        #expect(subParams2.after == savedCursor)

        // Server answers `mode: "replay"`, pushes one missed event, then sends `session/synced`.
        let nextCursor = Cursor(epoch: savedCursor.epoch, seq: savedCursor.seq + 1)
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: subReq2.id,
                    encodable: SubscribeResult.replay(SubscribeResult.Replay(cursor: nextCursor))
                )
            )
        )
        conn2.yield(
            .binary(
                WireFrameCodec.notification(
                    method: "session/event",
                    params: .object([
                        "session": .string(sessionID),
                        "epoch": .number(Double(nextCursor.epoch)),
                        "seq": .number(Double(nextCursor.seq)),
                        "event": .object(["type": .string("unknown_noop")]),
                    ])
                )
            )
        )
        conn2.yield(
            .binary(
                WireFrameCodec.notification(
                    method: "session/synced",
                    params: .object([
                        "session": .string(sessionID),
                        "cursor": .object([
                            "epoch": .number(Double(nextCursor.epoch)),
                            "seq": .number(Double(nextCursor.seq)),
                        ]),
                    ])
                )
            )
        )

        await recorder.waitForSynced(session: sessionID)
        #expect(await client.sessionCursor(for: sessionID) == nextCursor)
        #expect(await recorder.allProtocolErrors().isEmpty)
        await client.disconnect()
    }

    /// api.md §5: a session page left open through a reconnect subscribes again from its last cursor by itself.
    @Test func anOpenSessionSubscribesAgainFromItsCursorAfterAReconnect() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let (sessionID, snapshot) = try #require(fixture.abpSnapshots.first)

        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_abp"),
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            onEvent: { await recorder.record($0) }
        )
        let page = PageOwner()

        await client.connectOnce()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        let opened = Task {
            try await client.subscribeToDetail(sessionID: sessionID, owner: ObjectIdentifier(page), tailTurns: 20)
        }
        let first = try await conn1.nextRequest()
        #expect(first.method == "session/subscribe")
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: first.id, encodable: SubscribeResult.snapshot(SubscribeResult.Snapshot(snapshot: snapshot)))
            )
        )
        _ = try await opened.value

        conn1.yield(.closed(.network("hub restarted")))
        conn1.finish()
        await recorder.waitForState(.reconnecting(attempt: 0, delayMs: 0, lastFailure: .network("hub restarted")))

        await client.connectOnce()
        try await conn2.completeHandshake(fixture: fixture)
        let again = try await conn2.nextRequest()
        #expect(again.method == "session/subscribe")
        let params = try #require(again.params).decode(as: SubscribeParams.self)
        #expect(params.session == sessionID)
        #expect(params.after == snapshot.cursor)
        await client.disconnect()
    }
}

private final class PageOwner {}

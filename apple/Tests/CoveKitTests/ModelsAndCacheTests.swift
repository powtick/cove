import AgentBridgeKit
import Foundation
import Observation
import Testing

@testable import CoveKit

#if canImport(SQLite3)
    import SQLite3
#endif

@Suite("Models & Cache")
struct ModelsAndCacheTests {
    @MainActor
    @Test func projectHeadersFollowWorktreeChanges() throws {
        let fingerprint = try #require(Fingerprint(digest: Data(repeating: 0x11, count: 32)))
        let record = DomainRecord(id: "hub", name: "Hub", addresses: [], fingerprint: fingerprint)
        let model = DomainModel(record: record)
        let store = AppStore(domains: [model])
        func project(_ id: String, _ position: Int) -> CoveWorkspace {
            CoveWorkspace(
                id: id, device: "dev", position: position, kind: .dir, name: "Notes",
                path: "/projects/\(id)", worktrees: [])
        }
        func visible() -> [String] {
            store.mergedSessionTree().filtered(query: "notes").repositories.map(\.workspaceID)
        }
        model.apply(
            .topicChanged(
                .worktrees(
                    .init(
                        cursor: Cursor(epoch: 1, seq: 1),
                        upserts: [project("a", 1), project("b", 0)]))))
        #expect(visible() == ["b", "a"])
        #expect(store.mergedSessionTree().repositories.allSatisfy { $0.branches.isEmpty })
        model.apply(.topicChanged(.worktrees(.init(cursor: Cursor(epoch: 1, seq: 2), removes: ["b"]))))
        #expect(visible() == ["a"])
        #expect(model.workspaces["b"] == nil)
        model.apply(.topicChanged(.worktrees(.init(cursor: Cursor(epoch: 1, seq: 3), upserts: [project("b", 2)]))))
        #expect(visible() == ["a", "b"])
    }

    @Test func modelMenuDecodesSubscriptionAndProviderGroupNames() throws {
        let fixture = try MockHubFixture.loadDefault()
        let provider = try #require(fixture.providers.first)
        let groups = try #require(fixture.modelMenus[provider.agent])
        let subscription = try #require(groups.first { $0.provider == nil })
        #expect(subscription.name == nil)
        let registered = try #require(groups.first { $0.provider == provider.id })
        #expect(registered.name == provider.name)
    }

    @Test func resourceMetricsTiersAndDomainErrorDotRules() {
        #expect(ResourceMetrics.tier(percent: 0) == .normal)
        #expect(ResourceMetrics.tier(percent: 69) == .normal)
        #expect(ResourceMetrics.tier(percent: 70) == .warning)
        #expect(ResourceMetrics.tier(percent: 89) == .warning)
        #expect(ResourceMetrics.tier(percent: 90) == .critical)
        #expect(ResourceMetrics.tier(percent: 100) == .critical)

        #expect(ResourceMetrics.averageCPUPercent(perCore: [20, 40, 60, 80]) == 50)
        #expect(ResourceMetrics.usagePercent(usedBytes: 511_800, totalBytes: 512_000) == 100)

        // CPU >= 90% alone does NOT trigger domain red dot; memory or disk >= 90% DOES.
        #expect(!ResourceMetrics.triggersDomainError(memoryPercent: 67, diskPercent: 40))
        #expect(ResourceMetrics.triggersDomainError(memoryPercent: 90, diskPercent: 40))
        #expect(ResourceMetrics.triggersDomainError(memoryPercent: 60, diskPercent: 99))

        // Unreachable domains never show red even if cached backup failed or disk was 99%.
        #expect(
            !ResourceMetrics.domainHasError(
                reachable: false,
                backupFailed: true,
                updateFailed: true,
                onlineDeviceMetrics: [(memoryPercent: 95, diskPercent: 99)]
            )
        )
        #expect(
            ResourceMetrics.domainHasError(
                reachable: true,
                backupFailed: false,
                updateFailed: false,
                onlineDeviceMetrics: [(memoryPercent: 60, diskPercent: 99)]
            )
        )
    }

    @Test func sessionStatusDotAndAttachmentRules() {
        let ts = Timestamp(rawValue: "2026-12-07T01:00:00Z")
        let idleState = SessionState(presence: .live, activity: .idle, since: ts, fresh: true)
        let workingState = SessionState(presence: .live, activity: .working, since: ts, fresh: true)
        let erroredState = SessionState(
            presence: .live,
            activity: .idle,
            since: ts,
            fresh: true,
            error: SessionState.ErrorInfo(name: "rate_limit", message: "limit reached")
        )

        #expect(
            SessionStatusRules.dotState(
                sessionState: workingState,
                pendingInteractions: 1,
                lastActivityAt: "2026-12-07T01:00:00Z",
                seenAt: nil,
                domainReachable: false,
                deviceOnline: true
            ) == .offline
        )
        #expect(
            SessionStatusRules.dotState(
                sessionState: workingState,
                pendingInteractions: 1,
                lastActivityAt: "2026-12-07T01:00:00Z",
                seenAt: nil,
                domainReachable: true,
                deviceOnline: true
            ) == .waiting
        )
        #expect(
            SessionStatusRules.dotState(
                sessionState: erroredState,
                pendingInteractions: 0,
                lastActivityAt: "2026-12-07T01:00:00Z",
                seenAt: "2026-12-07T01:05:00Z",
                domainReachable: true,
                deviceOnline: true
            ) == .error
        )
        #expect(
            SessionStatusRules.dotState(
                sessionState: idleState,
                pendingInteractions: 0,
                lastActivityAt: "2026-12-07T01:10:00Z",
                seenAt: "2026-12-07T01:00:00Z",
                domainReachable: true,
                deviceOnline: true
            ) == .unread
        )
        #expect(
            SessionStatusRules.dotState(
                sessionState: idleState,
                pendingInteractions: 0,
                lastActivityAt: "2026-12-07T01:00:00Z",
                seenAt: "2026-12-07T01:00:00Z",
                domainReachable: true,
                deviceOnline: true
            ) == .none
        )
        // Fractional vs whole-second RFC 3339 representations of the same instant must compare equal.
        #expect(
            !SessionStatusRules.isUnread(lastActivityAt: "2026-12-07T01:00:00.000Z", seenAt: "2026-12-07T01:00:00Z"))
        #expect(
            !SessionStatusRules.isUnread(lastActivityAt: "2026-12-07T01:00:00Z", seenAt: "2026-12-07T01:00:00.000Z"))

        let cap = AttachmentCapability(
            acceptsFiles: true,
            maxImageBytes: 5_000_000,
            maxFileBytes: 500_000_000
        )
        #expect(
            AttachmentRules.decide(mime: "image/jpeg", sizeBytes: 1_000_000, sendAsFile: false, capability: cap)
                == .accepted(.image))
        #expect(
            AttachmentRules.decide(mime: "image/jpeg", sizeBytes: 1_000_000, sendAsFile: true, capability: cap)
                == .accepted(.attachment))
        #expect(
            AttachmentRules.decide(mime: "image/jpeg", sizeBytes: 10_000_000, sendAsFile: false, capability: cap)
                == .accepted(.attachment))
        #expect(
            AttachmentRules.decide(mime: "application/pdf", sizeBytes: 600_000_000, sendAsFile: false, capability: cap)
                == .tooLarge(maxBytes: 500_000_000))
    }

    @Test func sessionTreeMergesMultiDomainWithoutCollisionAndRetainsEndedSessionInPlace() {
        let sameIDA = ScopedSessionID(domainID: "hub-a", sessionID: "s1")
        let sameIDB = ScopedSessionID(domainID: "hub-b", sessionID: "s1")
        let endedViewed = ScopedSessionID(domainID: "hub-a", sessionID: "s2")

        let sessions = [
            SessionListEntry(
                scopedID: sameIDB,
                deviceID: "dev-2",
                deviceName: "Mac Studio",
                workspaceID: "ws-1",
                repoName: "cove",
                branch: "main",
                title: "Second domain s1",
                agent: "claude",
                dotState: .running,
                openedAt: "2026-12-07T02:00:00Z",
                lastActivityAt: "2026-12-07T02:30:00Z"
            ),
            SessionListEntry(
                scopedID: sameIDA,
                deviceID: "dev-1",
                deviceName: "Mac mini",
                workspaceID: "ws-1",
                repoName: "cove",
                branch: "main",
                title: "First domain s1",
                agent: "claude",
                dotState: .none,
                openedAt: "2026-12-07T01:00:00Z",
                lastActivityAt: "2026-12-07T01:05:00Z"
            ),
            SessionListEntry(
                scopedID: endedViewed,
                deviceID: "dev-1",
                deviceName: "Mac mini",
                workspaceID: "ws-1",
                repoName: "cove",
                branch: "main",
                title: "Ended while viewed",
                agent: "codex",
                dotState: .none,
                openedAt: "2026-12-07T01:30:00Z",
                archivedAt: "2026-12-07T02:45:00Z",
                lastActivityAt: "2026-12-07T02:45:00Z"
            ),
        ]

        let emptyWorktree = WorktreeListEntry(
            domainID: "hub-a",
            deviceID: "dev-1",
            deviceName: "Mac mini",
            workspaceID: "ws-1",
            repoName: "cove",
            worktreeID: "wt-empty",
            branch: "cove/feature-empty"
        )

        let main = WorktreeListEntry(
            domainID: "hub-a", deviceID: "dev-1", deviceName: "Mac mini", workspaceID: "ws-1",
            repoName: "cove", worktreeID: "main", branch: "main")
        let emptyRepo = SessionTreeBuilder.build(sessions: [], worktrees: [main, emptyWorktree], retainedInPlace: [])
        #expect(emptyRepo.repositories.first?.branches.isEmpty == true)
        #expect(emptyRepo.filtered(query: "feature").repositories.isEmpty)
        #expect(emptyRepo.filtered(query: "main").repositories.isEmpty)

        // While retained in place, `endedViewed` stays in active list rather than Archive.
        let whileViewing = SessionTreeBuilder.build(
            sessions: sessions,
            worktrees: [emptyWorktree],
            retainedInPlace: [endedViewed]
        )
        #expect(whileViewing.repositories.count == 2)
        #expect(whileViewing.repositories[0].domainID == "hub-a")
        #expect(whileViewing.repositories[1].domainID == "hub-b")
        #expect(whileViewing.repositories[0].branches.count == 1)
        #expect(whileViewing.repositories[0].branches[0].sessions.map(\.scopedID) == [sameIDA, endedViewed])
        #expect(whileViewing.archived.isEmpty)

        // After navigating away, `endedViewed` moves into Archive.
        let afterLeave = SessionTreeBuilder.build(
            sessions: sessions,
            worktrees: [emptyWorktree],
            retainedInPlace: []
        )
        #expect(afterLeave.repositories[0].branches[0].sessions.map(\.scopedID) == [sameIDA])
        #expect(afterLeave.archived.map(\.scopedID) == [endedViewed])
    }

    @MainActor
    @Test func domainModelAppliesTypedUpdatesResourceDeltasAndPersists() async throws {
        let fp = try #require(Fingerprint(digest: Data(repeating: 0x11, count: 32)))
        let record = DomainRecord(
            id: "hub-1",
            name: "Old",
            addresses: ["a.local:47600"],
            fingerprint: fp
        )
        let store = AppStore(domains: [DomainModel(record: record)])
        let model = try #require(store.domain(id: "hub-1"))

        let ts = Timestamp(rawValue: "2026-12-07T01:00:00Z")
        let domainInfo = Domain(
            hubID: "hub-1",
            name: "Workshop",
            hubVersion: "0.1.0",
            install: .direct,
            addrs: ["new.local:47600/"],
            fingerprint: fp.base64,
            settings: Domain.Settings(
                backup: Domain.Settings.Backup(
                    value: BackupSettings(auto: true, path: "/backups", keepDaily: 7, keepWeekly: 4),
                    version: 1
                ),
                connection: Domain.Settings.Connection(
                    value: ConnectionSettings(attachmentMaxBytes: 524_288_000),
                    version: 1
                )
            ),
            update: Domain.Update(),
            backup: Domain.Backup(running: false),
            recoveryMethod: .random
        )
        let domainChange = ChangedParams.domain(
            ChangedParams.DomainParams(cursor: Cursor(epoch: 1, seq: 1), value: domainInfo)
        )
        model.apply(.topicChanged(domainChange))
        #expect(model.record.name == "Workshop")
        #expect(model.record.addresses == ["new.local:47600"])

        let device1 = Device(
            id: "dev-1",
            name: "Mac mini",
            platform: .macos,
            isHub: true,
            clients: [],
            online: true,
            local: false,
            version: 1
        )
        let devicesChange = ChangedParams.devices(
            ChangedParams.Devices(cursor: Cursor(epoch: 1, seq: 1), upserts: [device1])
        )
        model.apply(.topicChanged(devicesChange))
        #expect(model.devices["dev-1"]?.name == "Mac mini")

        let highMem = Resources(
            cpu: Resources.Cpu(perCore: [15.0, 25.0], load: [0.5, 0.4, 0.3]),
            memory: Resources.Memory(usedBytes: 95, totalBytes: 100),
            disk: Resources.Disk(usedBytes: 50, totalBytes: 100, freeBytes: 50),
            uptimeS: 100,
            sampledAt: ts
        )
        model.apply(
            .topicChanged(
                .deviceResources(
                    ChangedParams.DeviceResources(cursor: Cursor(epoch: 1, seq: 1), value: ["dev-1": highMem])
                )
            )
        )
        #expect(model.devices["dev-1"]?.resources == highMem)
        #expect(!model.hasError)  // Still disconnected -> unreachable domain never shows red.
        model.apply(.stateChanged(.connected))
        #expect(model.hasError)  // Connected + 95% memory -> red domain error dot.

        // Persist domain + devices to cache and hydrate into a fresh DomainModel.
        let cache = InMemoryDomainCacheStore()
        try await model.persist(domainChange, to: cache)
        try await model.persist(devicesChange, to: cache)

        let partition = await cache.loadPartition(hubID: "hub-1")
        let fresh = DomainModel(record: record)
        fresh.hydrate(from: partition)
        #expect(fresh.record.name == "Workshop")
        #expect(fresh.record.addresses == ["new.local:47600"])
        #expect(fresh.devices["dev-1"]?.name == "Mac mini")

        // An older cached topic cannot discard the route that actually paired this client.
        var paired = record
        paired.remember("a.local:47600")
        let rejoined = DomainModel(record: paired)
        rejoined.hydrate(from: partition)
        #expect(rejoined.record.dialAddresses == ["a.local:47600"])
        #expect(rejoined.record.preferredAddress == "a.local:47600")

        // Steady-state resource heartbeats must not invalidate sessionListEntries or hasError.
        let normalRes1 = Resources(
            cpu: Resources.Cpu(perCore: [10.0, 20.0], load: [0.2, 0.2, 0.2]),
            memory: Resources.Memory(usedBytes: 40, totalBytes: 100),
            disk: Resources.Disk(usedBytes: 40, totalBytes: 100, freeBytes: 60),
            uptimeS: 200,
            sampledAt: ts
        )
        let normalRes2 = Resources(
            cpu: Resources.Cpu(perCore: [35.0, 45.0], load: [0.6, 0.5, 0.4]),
            memory: Resources.Memory(usedBytes: 55, totalBytes: 100),
            disk: Resources.Disk(usedBytes: 40, totalBytes: 100, freeBytes: 60),
            uptimeS: 205,
            sampledAt: ts
        )
        model.apply(
            .topicChanged(
                .deviceResources(
                    ChangedParams.DeviceResources(cursor: Cursor(epoch: 1, seq: 2), value: ["dev-1": normalRes1])
                )
            )
        )
        #expect(!model.hasError)

        nonisolated(unsafe) var homeInvalidated = false
        withObservationTracking {
            _ = model.sessionListEntries
            _ = model.worktreeListEntries
            _ = model.hasError
        } onChange: {
            homeInvalidated = true
        }
        model.apply(
            .topicChanged(
                .deviceResources(
                    ChangedParams.DeviceResources(cursor: Cursor(epoch: 1, seq: 3), value: ["dev-1": normalRes2])
                )
            )
        )
        #expect(!homeInvalidated)

        // Crossing into critical memory must notify hasError observers.
        model.apply(
            .topicChanged(
                .deviceResources(
                    ChangedParams.DeviceResources(cursor: Cursor(epoch: 1, seq: 4), value: ["dev-1": highMem])
                )
            )
        )
        #expect(homeInvalidated)
        #expect(model.hasError)

        // Clearing cached data resets derived error state cleanly.
        model.clearCachedData()
        #expect(!model.hasError)
    }

    @Test func cacheIsolatesPartitionsAndPersistsCursorsAndItems() async throws {
        let cache = InMemoryDomainCacheStore()
        try await exerciseCache(cache)

        #if canImport(SQLite3)
            let sqliteMemory = try SQLiteDomainCacheStore(fileURL: nil)
            try await exerciseCache(sqliteMemory)

            // Verify schema version mismatch wipes old cache cleanly on disk.
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("cove-cache-test-\(UUID().uuidString)", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }
            let dbURL = tempDir.appendingPathComponent("cache.sqlite")

            do {
                let first = try SQLiteDomainCacheStore(fileURL: dbURL)
                try await first.saveCursor(
                    Cursor(epoch: 2, seq: 5),
                    for: TopicKey(topic: .sessions),
                    hubID: "hub-1"
                )
                try await first.saveTopicValue(
                    .object(["name": .string("Studio")]),
                    for: TopicKey(topic: .domain),
                    hubID: "hub-1"
                )
                #if canImport(Darwin)
                    let dirExcluded = try tempDir.resourceValues(forKeys: [.isExcludedFromBackupKey])
                        .isExcludedFromBackup
                    let dbExcluded = try dbURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
                    #expect(dirExcluded == true)
                    #expect(dbExcluded == true)
                    let walURL = URL(fileURLWithPath: dbURL.path + "-wal")
                    let shmURL = URL(fileURLWithPath: dbURL.path + "-shm")
                    #expect(FileManager.default.fileExists(atPath: walURL.path))
                    #expect(FileManager.default.fileExists(atPath: shmURL.path))
                    #expect(
                        try walURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true
                    )
                    #expect(
                        try shmURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true
                    )
                #endif
            }

            // Bump user_version to an incompatible value to simulate a schema upgrade.
            var rawDB: OpaquePointer?
            #expect(sqlite3_open(dbURL.path, &rawDB) == SQLITE_OK)
            #expect(sqlite3_exec(rawDB, "PRAGMA user_version = 999;", nil, nil, nil) == SQLITE_OK)
            sqlite3_close(rawDB)

            let reopened = try SQLiteDomainCacheStore(fileURL: dbURL)
            let loaded = try await reopened.loadPartition(hubID: "hub-1")
            #expect(loaded.cursors.isEmpty)
        #endif
    }

    private func exerciseCache(_ cache: any DomainCacheStore) async throws {
        let sessionsKey = TopicKey(topic: .sessions)
        let domainKey = TopicKey(topic: .domain)

        try await cache.saveCursor(Cursor(epoch: 1, seq: 7), for: sessionsKey, hubID: "hub-a")
        try await cache.replaceTopicItems(
            [
                CachedTopicItem(itemID: "s1", sortOrder: 0, payload: .object(["id": .string("s1")])),
                CachedTopicItem(itemID: "s2", sortOrder: 1, payload: .object(["id": .string("s2")])),
            ],
            for: sessionsKey,
            hubID: "hub-a"
        )
        try await cache.upsertTopicItems(
            [CachedTopicItem(itemID: "s3", sortOrder: 2, payload: .object(["id": .string("s3")]))],
            removes: ["s1"],
            for: sessionsKey,
            hubID: "hub-a"
        )
        try await cache.saveTopicValue(
            .object(["name": .string("A")]), for: domainKey, hubID: "hub-a")
        try await cache.saveTopicValue(
            .object(["name": .string("B")]), for: domainKey, hubID: "hub-b")

        let partA = try await cache.loadPartition(hubID: "hub-a")
        #expect(partA.cursors[sessionsKey] == Cursor(epoch: 1, seq: 7))
        #expect(partA.topicItems[sessionsKey]?.map(\.itemID) == ["s2", "s3"])
        #expect(partA.topicValues[domainKey]?["name"]?.stringValue == "A")

        try await cache.clear(hubID: "hub-a")
        let clearedA = try await cache.loadPartition(hubID: "hub-a")
        #expect(clearedA.cursors.isEmpty)
        #expect(clearedA.topicItems.isEmpty)

        // Clearing hub-a must not affect hub-b.
        let partB = try await cache.loadPartition(hubID: "hub-b")
        #expect(partB.topicValues[domainKey]?["name"]?.stringValue == "B")
    }
}

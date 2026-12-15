import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Deterministic async gate used to suspend an in-flight `/abp` HTTP probe on demand.
private actor AsyncSignalGate {
    private var entered = false
    private var enterWaiter: CheckedContinuation<Void, Never>?
    private var releaseWaiter: CheckedContinuation<Void, Never>?

    func enterAndWait() async {
        entered = true
        enterWaiter?.resume()
        enterWaiter = nil
        await withCheckedContinuation { continuation in
            releaseWaiter = continuation
        }
    }

    func waitUntilEntered() async {
        if entered { return }
        await withCheckedContinuation { continuation in
            enterWaiter = continuation
        }
    }

    func release() {
        releaseWaiter?.resume()
        releaseWaiter = nil
    }
}

@Suite("MockHub Auth & Closing Lifecycle")
struct MockHubAuthLifecycleTests {

    @MainActor
    @Test func terminalHandshakeStatesStickAfterCloseAndHubOutdatedRetriesWithBackoff() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        // 1) `client_outdated` from `initialize`: close() emits `.closed(.normal)`, yet state MUST stick.
        do {
            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_test"),
                clientVersion: "0.1.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            conn.yield(.opened)
            let initReq = try await conn.nextRequest()
            conn.yield(
                .binary(
                    WireFrameCodec.rpcError(
                        id: initReq.id,
                        code: -32_007,
                        message: "Client outdated",
                        data: .object(["name": .string("client_outdated"), "min_version": .string("0.3.0")])
                    )
                )
            )
            await recorder.waitForState(.clientOutdated(minVersion: "0.3.0"))
            // Wait deterministically for the closed stream's consumer loop to terminate.
            await conn.waitUntilTerminated()
            #expect(await client.connectionState == .clientOutdated(minVersion: "0.3.0"))
            #expect(await delayGate.delays().isEmpty)
        }

        // 2) `credential_revoked` from `_cove/hello`: state sticks at `.credentialRevoked`
        //    and DomainRuntime removes the credential, domain record, cache, and drafts.
        do {
            let credStore = InMemoryCredentialStore()
            let cache = InMemoryDomainCacheStore()
            let config = LocalConfigStore.inMemory()
            let store = DomainStore(credentials: credStore, cache: cache, configStore: config)
            try await store.upsert(record, credential: DomainCredential(token: "cvc_revoked"))
            await cache.saveTopicValue(
                .object(["name": .string("Studio")]),
                for: TopicKey(topic: .domain),
                hubID: record.id
            )
            _ = await config.update { $0.drafts["\(record.id)::s1"] = "unsent" }

            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let model = DomainModel(record: record)
            let recorder = RuntimeEventRecorder()
            let runtime = DomainRuntime(
                model: model,
                credential: DomainCredential(token: "cvc_revoked"),
                domainStore: store,
                cache: cache,
                clientVersion: "0.2.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { event in Task { await recorder.record(event) } }
            )

            await runtime.client.start()
            conn.yield(.opened)
            let initReq = try await conn.nextRequest()
            conn.yield(
                .binary(WireFrameCodec.rpcSuccess(id: initReq.id, result: try fixture.makeInitializeResultJSON()))
            )
            let helloReq = try await conn.nextRequest()
            conn.yield(
                .binary(
                    WireFrameCodec.rpcError(
                        id: helloReq.id,
                        code: -32_008,
                        message: "Credential revoked",
                        data: .object(["name": .string("credential_revoked")])
                    )
                )
            )
            await recorder.waitForState(.credentialRevoked)
            await conn.waitUntilTerminated()

            #expect(model.connectionState == .credentialRevoked)
            #expect(await runtime.client.connectionState == .credentialRevoked)
            #expect(try await store.credential(for: record.id) == nil)
            #expect(try await store.domain(id: record.id) == nil)
            #expect(await cache.loadPartition(hubID: record.id).topicValues.isEmpty)
            #expect(await config.load().drafts["\(record.id)::s1"] == nil)
            await config.resetAll()
        }

        // 3) `unsupported_version` (`hubOutdated`): state stays `.hubOutdated` (never overwritten by
        //    `.reconnecting`) AND keeps retrying on backoff until the upgraded hub accepts API v2.
        do {
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_upgrade"),
                clientVersion: "0.3.0",
                supportedAPIVersions: [2],
                transport: transport,
                backoff: BackoffPolicy(initialDelayMs: 500, maxDelayMs: 5_000),
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            conn1.yield(.opened)
            let initReq1 = try await conn1.nextRequest()
            conn1.yield(
                .binary(WireFrameCodec.rpcSuccess(id: initReq1.id, result: try fixture.makeInitializeResultJSON()))
            )
            let helloReq1 = try await conn1.nextRequest()
            conn1.yield(
                .binary(
                    WireFrameCodec.rpcError(
                        id: helloReq1.id,
                        code: -32_007,
                        message: "Unsupported API",
                        data: .object(["name": .string("unsupported_version"), "api": .array([.number(1)])])
                    )
                )
            )

            await recorder.waitForState(.hubOutdated(supportedAPI: [1]))
            let delays = await delayGate.waitForDelayCall(count: 1)
            #expect(delays == [500])
            await conn1.waitUntilTerminated()
            // Must remain `.hubOutdated`, never rewritten to `.reconnecting`.
            #expect(await client.connectionState == .hubOutdated(supportedAPI: [1]))

            // Release backoff retry: hub has now upgraded to API v2 and handshake succeeds without
            // flashing `.connecting` or `.handshaking` during background retry.
            await delayGate.resumeNext()
            await transport.waitForDialCount(2)
            try await conn2.completeHandshake(fixture: fixture, api: 2)
            await recorder.waitForState(.connected)
            #expect(await client.connectionState == .connected)
            let recorded = await recorder.allStates()
            #expect(
                recorded == [
                    .connecting(address: record.addresses[0], attempt: 1),
                    .handshaking,
                    .hubOutdated(supportedAPI: [1]),
                    .connected,
                ]
            )
            await client.disconnect()
        }
    }

    @MainActor
    @Test func abpUnauthorizedProbesRemoveDomainForRevokedAndInvalidCredentials() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        func makeRuntime(errorName: String, cache: InMemoryDomainCacheStore, config: LocalConfigStore)
            async throws -> (DomainRuntime, InMemoryCredentialStore, DomainStore, DomainModel)
        {
            let credStore = InMemoryCredentialStore()
            let store = DomainStore(credentials: credStore, cache: cache, configStore: config)
            try await store.upsert(record, credential: DomainCredential(token: "cvc_offline"))
            await cache.saveTopicValue(
                .object(["name": .string("Studio")]),
                for: TopicKey(topic: .domain),
                hubID: record.id
            )
            _ = await config.update { $0.drafts["\(record.id)::s1"] = "offline draft" }

            let conn = ScriptedWebSocketConnection()
            let wsTransport = SequencedWebSocketTransport(connections: [conn])
            let httpTransport = ScriptedHTTPTransport { req, _, _ in
                #expect(req.method == "GET")
                #expect(req.path == "/abp")
                #expect(req.bearerToken == "cvc_offline")
                return HTTPResponse(
                    statusCode: 401,
                    body: Data(#"{"error":{"name":"\#(errorName)","retryable":false}}"#.utf8)
                )
            }
            let delayGate = ControllableDelayGate()
            let model = DomainModel(record: record)
            model.replaceSessions(fixture.sessions, cursor: Cursor(epoch: 1, seq: 5))
            let recorder = RuntimeEventRecorder()
            let runtime = DomainRuntime(
                model: model,
                credential: DomainCredential(token: "cvc_offline"),
                domainStore: store,
                cache: cache,
                clientVersion: "0.2.0",
                transport: wsTransport,
                httpTransport: httpTransport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { event in Task { await recorder.record(event) } }
            )

            await runtime.client.start()
            conn.yield(.closed(.unauthorized(errorName: nil)))
            conn.finish()

            await recorder.waitForState(.credentialRevoked)
            #expect(model.connectionState == .credentialRevoked)
            #expect(model.sessions.isEmpty)
            #expect(try await store.credential(for: record.id) == nil)
            #expect(try await store.domain(id: record.id) == nil)
            #expect(await cache.loadPartition(hubID: record.id).topicValues.isEmpty)
            #expect(await config.load().drafts["\(record.id)::s1"] == nil)
            return (runtime, credStore, store, model)
        }

        // Both `/abp` 401 names mean this pairing is dead; there is no login to recover it.
        for errorName in ["credential_revoked", "invalid_credentials"] {
            let cache = InMemoryDomainCacheStore()
            let config = LocalConfigStore.inMemory()
            let (runtime, _, _, _) = try await makeRuntime(errorName: errorName, cache: cache, config: config)
            await runtime.client.disconnect()
            await config.resetAll()
        }

        // `426 Upgrade Required` means the credential IS valid -> normal reconnect.
        do {
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let wsTransport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let httpTransport = ScriptedHTTPTransport { _, _, _ in
                HTTPResponse(statusCode: 426, body: Data("WebSocket upgrade expected\n".utf8))
            }
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_valid"),
                clientVersion: "0.2.0",
                transport: wsTransport,
                httpTransport: httpTransport,
                backoff: BackoffPolicy(initialDelayMs: 500),
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            conn1.yield(.closed(.unauthorized(errorName: nil)))
            conn1.finish()

            let delays = await delayGate.waitForDelayCall(count: 1)
            #expect(delays == [500])
            await delayGate.resumeNext()
            await wsTransport.waitForDialCount(2)
            try await conn2.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            #expect(await client.connectionState == .connected)
            await client.disconnect()
        }
    }

    @MainActor
    @Test func closingCredentialRevokedRemovesEverythingAndHubRestartingReconnects() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        // 1) `credential_revoked`: removes credential, domain record, cache, and drafts.
        do {
            let credStore = InMemoryCredentialStore()
            let cache = InMemoryDomainCacheStore()
            let config = LocalConfigStore.inMemory()
            let store = DomainStore(credentials: credStore, cache: cache, configStore: config)
            try await store.upsert(record, credential: DomainCredential(token: "cvc_rev"))
            await cache.saveTopicValue(
                .object(["name": .string("Studio")]),
                for: TopicKey(topic: .domain),
                hubID: record.id
            )
            _ = await config.update { $0.drafts["\(record.id)::s1"] = "drop draft" }

            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let model = DomainModel(record: record)
            let recorder = RuntimeEventRecorder()
            let runtime = DomainRuntime(
                model: model,
                credential: DomainCredential(token: "cvc_rev"),
                domainStore: store,
                cache: cache,
                clientVersion: "0.2.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { event in Task { await recorder.record(event) } }
            )

            await runtime.client.start()
            try await conn.completeHandshake(fixture: fixture)
            conn.yield(
                .binary(
                    WireFrameCodec.notification(
                        method: CoveNotifications.connectionClosing.name,
                        params: .object(["reason": .string("credential_revoked")])
                    )
                )
            )
            conn.yield(.closed(.normal))
            conn.finish()

            await recorder.waitForState(.credentialRevoked)
            #expect(model.connectionState == .credentialRevoked)
            #expect(try await store.credential(for: record.id) == nil)
            #expect(try await store.domain(id: record.id) == nil)
            #expect(await cache.loadPartition(hubID: record.id).topicValues.isEmpty)
            #expect(await config.load().drafts["\(record.id)::s1"] == nil)
        }

        // 2) `hub_restarting`: reconnect with normal exponential backoff.
        do {
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_restart"),
                clientVersion: "0.2.0",
                transport: transport,
                backoff: BackoffPolicy(initialDelayMs: 500),
                liveness: ConnectionLivenessPolicy(pingIntervalMs: 0),
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            try await conn1.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await recorder.resetStates()
            conn1.yield(
                .binary(
                    WireFrameCodec.notification(
                        method: CoveNotifications.connectionClosing.name,
                        params: .object(["reason": .string("hub_restarting")])
                    )
                )
            )
            conn1.yield(.closed(.normal))
            conn1.finish()

            let delays = await delayGate.waitForDelayCall(count: 1)
            #expect(delays == [500])
            await delayGate.resumeNext()
            await transport.waitForDialCount(2)
            try await conn2.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            #expect(await client.connectionState == .connected)
            await client.disconnect()
        }
    }

    /// Must-fix #4: Repeated backoff retries while in `.hubOutdated` MUST NOT flash `.connecting` or
    /// `.handshaking`, whereas an explicit manual `start()` Retry DOES show `.connecting` -> `.handshaking`.
    @MainActor
    @Test func hubOutdatedBackoffRetriesStaySteadyWhileManualRetryShowsConnecting() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let conn3 = ScriptedWebSocketConnection()
        let conn4 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2, conn3, conn4])
        let delayGate = ControllableDelayGate()
        let recorder = RuntimeEventRecorder()

        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_outdated"),
            clientVersion: "0.3.0",
            supportedAPIVersions: [2],
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500, maxDelayMs: 5_000),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            onEvent: { await recorder.record($0) }
        )

        func replyUnsupported(_ conn: ScriptedWebSocketConnection) async throws {
            conn.yield(.opened)
            let initReq = try await conn.nextRequest()
            conn.yield(
                .binary(WireFrameCodec.rpcSuccess(id: initReq.id, result: try fixture.makeInitializeResultJSON()))
            )
            let helloReq = try await conn.nextRequest()
            conn.yield(
                .binary(
                    WireFrameCodec.rpcError(
                        id: helloReq.id,
                        code: -32_007,
                        message: "Unsupported API",
                        data: .object(["name": .string("unsupported_version"), "api": .array([.number(1)])])
                    )
                )
            )
        }

        await client.start()
        try await replyUnsupported(conn1)
        await recorder.waitForState(.hubOutdated(supportedAPI: [1]))
        _ = await delayGate.waitForDelayCall(count: 1)

        // First background retry: hub is STILL outdated -> ZERO state transitions emitted!
        await recorder.resetStates()
        await delayGate.resumeNext()
        await transport.waitForDialCount(2)
        try await replyUnsupported(conn2)
        let delays = await delayGate.waitForDelayCall(count: 2)
        #expect(delays == [500, 1000])
        await conn2.waitUntilTerminated()
        #expect(await recorder.allStates().isEmpty)
        #expect(await client.connectionState == .hubOutdated(supportedAPI: [1]))

        // Explicit manual retry via `start()`: MUST show `.connecting` -> `.handshaking`.
        await client.start()
        await transport.waitForDialCount(3)
        try await replyUnsupported(conn3)
        _ = await delayGate.waitForDelayCall(count: 3)
        await conn3.waitUntilTerminated()
        #expect(
            await recorder.allStates() == [
                .connecting(address: record.addresses[0], attempt: 1),
                .handshaking,
                .hubOutdated(supportedAPI: [1]),
            ]
        )

        // Next background retry succeeds: transitions directly `.hubOutdated` -> `.connected`.
        await recorder.resetStates()
        await delayGate.resumeNext()
        await transport.waitForDialCount(4)
        try await conn4.completeHandshake(fixture: fixture, api: 2)
        await recorder.waitForState(.connected)
        #expect(await recorder.allStates() == [.connected])
        await client.disconnect()
    }

    /// `/abp` 503 retries with backoff instead of removing the domain; a stale `/abp` probe finishing
    /// after a manual `start()` is discarded via the generation check.
    @MainActor
    @Test func abp503RetryAndStaleProbeGenerationGuard() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        // 1) `/abp` probe returns 503 -> transient backoff retry, credential NOT deleted.
        do {
            let credStore = InMemoryCredentialStore()
            let cache = InMemoryDomainCacheStore()
            let store = DomainStore(credentials: credStore, cache: cache, configStore: .inMemory())
            try await store.upsert(record, credential: DomainCredential(token: "cvc_503"))

            let conn = ScriptedWebSocketConnection()
            let wsTransport = SequencedWebSocketTransport(connections: [conn])
            let httpTransport = ScriptedHTTPTransport { _, _, _ in
                HTTPResponse(statusCode: 503, body: Data("Hub restarting".utf8))
            }
            let delayGate = ControllableDelayGate()
            let model = DomainModel(record: record)
            let runtime = DomainRuntime(
                model: model,
                credential: DomainCredential(token: "cvc_503"),
                domainStore: store,
                cache: cache,
                clientVersion: "0.2.0",
                transport: wsTransport,
                httpTransport: httpTransport,
                backoff: BackoffPolicy(initialDelayMs: 500),
                sleepMs: { ms in try await delayGate.wait(ms: ms) }
            )

            await runtime.client.start()
            conn.yield(.closed(.unauthorized(errorName: nil)))
            conn.finish()

            let delays = await delayGate.waitForDelayCall(count: 1)
            #expect(delays == [500])
            #expect(try await store.credential(for: record.id) != nil)
            await runtime.client.disconnect()
        }

        // 2) Stale `/abp` probe finishing after a new `start()` must be ignored via generation guard.
        do {
            let probeGate = AsyncSignalGate()
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let wsTransport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let httpTransport = ScriptedHTTPTransport { _, _, _ in
                await probeGate.enterAndWait()
                return HTTPResponse(
                    statusCode: 401,
                    body: Data(#"{"error":{"name":"credential_revoked","retryable":false}}"#.utf8)
                )
            }
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_gen"),
                clientVersion: "0.2.0",
                transport: wsTransport,
                httpTransport: httpTransport,
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            conn1.yield(.closed(.unauthorized(errorName: nil)))
            conn1.finish()
            await probeGate.waitUntilEntered()

            // User starts a fresh connection while the old probe is suspended.
            await client.start()
            await wsTransport.waitForDialCount(2)
            try await conn2.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)

            // Now let the stale probe return 401 `credential_revoked`: MUST be discarded!
            await probeGate.release()
            let barrierTask = Task { try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
            let barrierReq = try await conn2.nextRequest()
            conn2.yield(
                .binary(
                    try WireFrameCodec.rpcSuccess(
                        id: barrierReq.id,
                        encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                    )
                )
            )
            _ = try await barrierTask.value

            #expect(await client.connectionState == .connected)
            await client.disconnect()
        }
    }
}

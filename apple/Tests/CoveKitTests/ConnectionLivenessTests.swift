import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

// Synchronized via `lock` for deterministic virtual-time tests.
private final class FakeClock: @unchecked Sendable {
    private let lock = NSLock()
    private var currentMs: Int

    init(initialMs: Int = 0) {
        self.currentMs = initialMs
    }

    func nowMs() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return currentMs
    }

    func advance(by ms: Int) {
        lock.lock()
        currentMs += ms
        lock.unlock()
    }
}

private actor PerAddressTransport: WebSocketTransport {
    private var queues: [String: [ScriptedWebSocketConnection]]
    private var dialCounts: [String: Int] = [:]

    init(queues: [String: [ScriptedWebSocketConnection]]) {
        self.queues = queues
    }

    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        let host = url.host ?? ""
        dialCounts[host, default: 0] += 1
        guard var queue = queues[host], !queue.isEmpty else {
            throw ConnectionFailure.network("No scripted connection left for \(host)")
        }
        let next = queue.removeFirst()
        queues[host] = queue
        return next
    }

    func dials(for host: String) -> Int {
        dialCounts[host, default: 0]
    }
}

@Suite("Connection Liveness & Foreground Recovery", .timeLimit(.minutes(1)))
struct ConnectionLivenessTests {
    @Test func livenessPolicyMatchesDesktopConstants() {
        let defaults = ConnectionLivenessPolicy()
        #expect(ConnectionLivenessPolicy.pingMethod == "ping")
        #expect(ConnectionLivenessPolicy.defaultPingIntervalMs == 20_000)
        #expect(ConnectionLivenessPolicy.defaultDeadIntervalCount == 2)
        #expect(ConnectionLivenessPolicy.defaultDeadAfterMs == 40_000)
        #expect(ConnectionLivenessPolicy.defaultForegroundProbeTimeoutMs == 15_000)
        #expect(defaults.pingIntervalMs == 20_000)
        #expect(defaults.deadAfterMs == 40_000)
        #expect(defaults.foregroundProbeTimeoutMs == 15_000)

        let custom = ConnectionLivenessPolicy(pingIntervalMs: 5_000)
        #expect(custom.pingIntervalMs == 5_000)
        #expect(custom.deadAfterMs == 10_000)
    }

    @Test func sendFailureTearsDownSocketAndReconnectsWithBackoff() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 1_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_send_fail"),
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        await recorder.resetStates()

        await conn1.setSendError(ConnectionFailure.network("broken pipe"))
        await #expect(throws: CoveCallError.disconnected) {
            _ = try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0)
        }

        await delayGate.waitForPendingDelay(ms: 500)
        #expect(await conn1.isClosed)
        if case .reconnecting(let attempt, let delayMs, let lastFailure) = await client.connectionState {
            #expect(attempt == 1)
            #expect(delayMs == 500)
            if case .network(let detail) = lastFailure {
                #expect(detail.contains("send failed"))
            } else {
                Issue.record("Expected network failure, got \(String(describing: lastFailure))")
            }
        } else {
            Issue.record("Expected reconnecting state, got \(await client.connectionState)")
        }

        #expect(await delayGate.resumeFirst(ms: 500))
        await transport.waitForDialCount(2)
        try await conn2.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)

        let callTask = Task { try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let req = try await conn2.nextRequest()
        #expect(req.method == CoveOps.domainGet.name)
        conn2.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: req.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                )
            )
        )
        let result = try await callTask.value
        #expect(result.domain.hubID == fixture.domain.hubID)
        await client.disconnect()
    }

    @Test func silentSocketIsTornDownAndReconnectedAfterTwoWatchdogIntervals() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 1_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_watchdog"),
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        await recorder.resetStates()

        // First interval (20 s): probes with `ping`, stays connected while waiting for inbound traffic.
        await delayGate.waitForPendingDelay(ms: ConnectionLivenessPolicy.defaultPingIntervalMs)
        clock.advance(by: ConnectionLivenessPolicy.defaultPingIntervalMs)
        #expect(await delayGate.resumeFirst(ms: ConnectionLivenessPolicy.defaultPingIntervalMs))

        let pingReq = try await conn1.nextRequest()
        #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)
        await delayGate.waitForPendingDelay(ms: ConnectionLivenessPolicy.defaultPingIntervalMs)
        #expect(await client.connectionState == .connected)
        #expect(await !conn1.isClosed)

        // Second silent interval (40 s = 2x): declares socket dead, tears down, and reconnects with backoff.
        clock.advance(by: ConnectionLivenessPolicy.defaultPingIntervalMs)
        #expect(await delayGate.resumeFirst(ms: ConnectionLivenessPolicy.defaultPingIntervalMs))

        await recorder.waitForState(
            .reconnecting(attempt: 1, delayMs: 500, lastFailure: .network("heartbeat timeout"))
        )
        #expect(await conn1.isClosed)
        await delayGate.waitForPendingDelay(ms: 500)

        #expect(await delayGate.resumeFirst(ms: 500))
        await transport.waitForDialCount(2)
        try await conn2.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        await client.disconnect()
    }

    @Test func inboundActivityRefreshesWatchdogAndKeepsConnectionAlive() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 1_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_alive"),
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)

        for _ in 0..<2 {
            await delayGate.waitForPendingDelay(ms: ConnectionLivenessPolicy.defaultPingIntervalMs)
            clock.advance(by: ConnectionLivenessPolicy.defaultPingIntervalMs)
            #expect(await delayGate.resumeFirst(ms: ConnectionLivenessPolicy.defaultPingIntervalMs))
            let pingReq = try await conn1.nextRequest()
            #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)
            conn1.yield(.binary(WireFrameCodec.rpcSuccess(id: pingReq.id, result: .object([:]))))
        }

        // Sync barrier so the last pong frame has been processed before asserting state.
        let barrier = Task { try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let req = try await conn1.nextRequest()
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: req.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                )
            )
        )
        _ = try await barrier.value

        #expect(await client.connectionState == .connected)
        #expect(await !conn1.isClosed)
        #expect(await transport.currentDialCount() == 1)
        await client.disconnect()
    }

    @Test func foregroundWhileBackingOffResetsBackoffAndDialsImmediately() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let conn3 = ScriptedWebSocketConnection()
        let conn4 = ScriptedWebSocketConnection()
        let conn5 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2, conn3, conn4, conn5])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock()
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_backoff"),
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500, maxDelayMs: 30_000),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        // Drive backoff to attempt 3 (2,000 ms).
        await client.start()
        conn1.yield(.closed(.network("offline-1")))
        conn1.finish()
        await delayGate.waitForPendingDelay(ms: 500)
        #expect(await delayGate.resumeFirst(ms: 500))
        await transport.waitForDialCount(2)

        conn2.yield(.closed(.network("offline-2")))
        conn2.finish()
        await delayGate.waitForPendingDelay(ms: 1_000)
        #expect(await delayGate.resumeFirst(ms: 1_000))
        await transport.waitForDialCount(3)

        conn3.yield(.closed(.network("offline-3")))
        conn3.finish()
        await delayGate.waitForPendingDelay(ms: 2_000)
        #expect(
            await client.connectionState
                == .reconnecting(attempt: 3, delayMs: 2_000, lastFailure: .network("offline-3"))
        )

        // Foreground must cancel the 2,000 ms backoff and dial conn4 immediately without resuming delayGate.
        await client.resumeOnForeground()
        #expect(await client.connectionState == .connecting(address: record.addresses[0], attempt: 1))
        await transport.waitForDialCount(4)

        // If that immediate foreground dial fails, backoff must have been reset to attempt 1 (500 ms).
        conn4.yield(.closed(.network("offline-4")))
        conn4.finish()
        await delayGate.waitForPendingDelay(ms: 500)
        #expect(
            await client.connectionState
                == .reconnecting(attempt: 1, delayMs: 500, lastFailure: .network("offline-4"))
        )

        // A second foreground resumes immediately again and connects on conn5.
        await client.resumeOnForeground()
        await transport.waitForDialCount(5)
        try await conn5.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        #expect(await client.connectionState == .connected)
        await client.disconnect()
    }

    @Test func foregroundWhileDisconnectedDialsAndSkipsTerminalStates() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        // 1) Disconnected with a credential dials immediately.
        do {
            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_disc"),
                clientVersion: "0.2.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                nowMs: { 0 },
                onEvent: { await recorder.record($0) }
            )

            #expect(await client.connectionState == .disconnected)
            await client.resumeOnForeground()
            #expect(await client.connectionState == .connecting(address: record.addresses[0], attempt: 1))
            await transport.waitForDialCount(1)
            try await conn.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await client.disconnect()
        }

        // 2) Terminal `.clientOutdated` must NOT redial on foreground.
        do {
            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_old"),
                clientVersion: "0.1.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                nowMs: { 0 },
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
            await client.resumeOnForeground()
            #expect(await transport.currentDialCount() == 1)
            #expect(await client.connectionState == .clientOutdated(minVersion: "0.3.0"))
        }

        // 3) Non-recoverable `.fingerprintMismatch` must NOT redial on foreground.
        do {
            let conn = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn])
            let delayGate = ControllableDelayGate()
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_pin"),
                clientVersion: "0.2.0",
                transport: transport,
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                nowMs: { 0 },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            conn.yield(.closed(.tlsPinMismatch))
            conn.finish()
            await recorder.waitForState(.reconnecting(attempt: 0, delayMs: 0, lastFailure: .fingerprintMismatch))
            await client.resumeOnForeground()
            #expect(await transport.currentDialCount() == 1)
            #expect(
                await client.connectionState
                    == .reconnecting(attempt: 0, delayMs: 0, lastFailure: .fingerprintMismatch)
            )
        }
    }

    @Test func foregroundWhileHealthyKeepsConnectionAndPendingCalls() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 5_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_healthy"),
            clientVersion: "0.2.0",
            transport: transport,
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)

        // Start a pending RPC before returning to foreground.
        let pendingCall = Task { try await client.call(CoveOps.domainGet, Empty(), timeoutMs: 0) }
        let domainReq = try await conn1.nextRequest()
        #expect(domainReq.method == CoveOps.domainGet.name)

        // Foreground sends one lightweight `ping` probe; answering it keeps the connection intact.
        let resumeTask = Task { await client.resumeOnForeground() }
        let pingReq = try await conn1.nextRequest()
        #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)
        conn1.yield(.binary(WireFrameCodec.rpcSuccess(id: pingReq.id, result: .object([:]))))
        await resumeTask.value

        #expect(await client.connectionState == .connected)
        #expect(await !conn1.isClosed)
        #expect(await transport.currentDialCount() == 1)

        // The earlier pending RPC completes normally on the same connection.
        conn1.yield(
            .binary(
                try WireFrameCodec.rpcSuccess(
                    id: domainReq.id,
                    encodable: DomainGetResult(domain: fixture.domain, cursor: Cursor(epoch: 1, seq: 1))
                )
            )
        )
        let domainResult = try await pendingCall.value
        #expect(domainResult.domain.hubID == fixture.domain.hubID)
        await client.disconnect()
    }

    @Test func foregroundWithUnansweredProbeTearsDownAndRedialsImmediately() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 1_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_probe_timeout"),
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        await recorder.resetStates()

        let resumeTask = Task { await client.resumeOnForeground() }
        let pingReq = try await conn1.nextRequest()
        #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)

        // Leave `ping` unanswered and fire the foreground probe timeout (15,000 ms).
        await delayGate.waitForPendingDelay(ms: ConnectionLivenessPolicy.defaultForegroundProbeTimeoutMs)
        clock.advance(by: ConnectionLivenessPolicy.defaultForegroundProbeTimeoutMs)
        #expect(await delayGate.resumeFirst(ms: ConnectionLivenessPolicy.defaultForegroundProbeTimeoutMs))

        await resumeTask.value
        #expect(await conn1.isClosed)

        // Must redial immediately without waiting on backoff.
        await transport.waitForDialCount(2)
        try await conn2.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        #expect(await client.connectionState == .connected)
        await client.disconnect()
    }

    @Test func foregroundProbeSendFailureRedialsImmediatelyWithoutBackoff() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let conn1 = ScriptedWebSocketConnection()
        let conn2 = ScriptedWebSocketConnection()
        let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
        let delayGate = ControllableDelayGate()
        let clock = FakeClock(initialMs: 1_000)
        let recorder = RuntimeEventRecorder()
        let client = DomainClient(
            domain: record,
            credential: DomainCredential(token: "cvc_probe_send_fail"),
            clientVersion: "0.2.0",
            transport: transport,
            backoff: BackoffPolicy(initialDelayMs: 500),
            sleepMs: { ms in try await delayGate.wait(ms: ms) },
            nowMs: { clock.nowMs() },
            onEvent: { await recorder.record($0) }
        )

        await client.start()
        try await conn1.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        await recorder.resetStates()

        await conn1.setSendError(ConnectionFailure.network("socket closed in background"))
        await client.resumeOnForeground()
        await transport.waitForDialCount(2)
        #expect(await conn1.isClosed)
        try await conn2.completeHandshake(fixture: fixture)
        await recorder.waitForState(.connected)
        #expect(await client.connectionState == .connected)
        await client.disconnect()
    }

    @Test func socketCloseOrWatchdogDeathDuringForegroundProbeRedialsImmediately() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()

        // 1) Socket closes while foreground probe is awaiting `ping`: cancels probe and redials at once.
        do {
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let delayGate = ControllableDelayGate()
            let clock = FakeClock(initialMs: 1_000)
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_close_during_probe"),
                clientVersion: "0.2.0",
                transport: transport,
                backoff: BackoffPolicy(initialDelayMs: 500),
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                nowMs: { clock.nowMs() },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            try await conn1.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await recorder.resetStates()

            let resumeTask = Task { await client.resumeOnForeground() }
            let pingReq = try await conn1.nextRequest()
            #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)

            conn1.yield(.closed(.network("peer reset")))
            conn1.finish()
            await resumeTask.value

            await transport.waitForDialCount(2)
            try await conn2.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await client.disconnect()
        }

        // 2) Watchdog expires (e.g. after long background sleep) while foreground probe is in flight:
        //    cancels watchdog and probe cleanly and still redials at once without backoff.
        do {
            let conn1 = ScriptedWebSocketConnection()
            let conn2 = ScriptedWebSocketConnection()
            let transport = SequencedWebSocketTransport(connections: [conn1, conn2])
            let delayGate = ControllableDelayGate()
            let clock = FakeClock(initialMs: 1_000)
            let recorder = RuntimeEventRecorder()
            let client = DomainClient(
                domain: record,
                credential: DomainCredential(token: "cvc_watchdog_during_probe"),
                clientVersion: "0.2.0",
                transport: transport,
                backoff: BackoffPolicy(initialDelayMs: 500),
                sleepMs: { ms in try await delayGate.wait(ms: ms) },
                nowMs: { clock.nowMs() },
                onEvent: { await recorder.record($0) }
            )

            await client.start()
            try await conn1.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await recorder.resetStates()
            await delayGate.waitForPendingDelay(ms: ConnectionLivenessPolicy.defaultPingIntervalMs)

            let resumeTask = Task { await client.resumeOnForeground() }
            let pingReq = try await conn1.nextRequest()
            #expect(pingReq.method == ConnectionLivenessPolicy.pingMethod)

            // Simulate waking after 60 s of sleep: watchdog tick sees silence >= 40 s.
            clock.advance(by: 60_000)
            #expect(await delayGate.resumeFirst(ms: ConnectionLivenessPolicy.defaultPingIntervalMs))
            await resumeTask.value

            await transport.waitForDialCount(2)
            #expect(await conn1.isClosed)
            try await conn2.completeHandshake(fixture: fixture)
            await recorder.waitForState(.connected)
            await client.disconnect()
        }
    }

    @MainActor
    @Test func coordinatorResumeOnForegroundResumesEligibleDomainsAndSkipsUnreadable() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let base = try fixture.makeDomainRecord()

        let healthyRecord = DomainRecord(
            id: base.id,
            name: "Healthy",
            addresses: ["healthy.local:47600"],
            fingerprint: base.fingerprint
        )
        let disconnectedRecord = DomainRecord(
            id: "hub-disconnected",
            name: "Disconnected",
            addresses: ["disconnected.local:47600"],
            fingerprint: base.fingerprint
        )
        let unreadableRecord = DomainRecord(
            id: "hub-unreadable",
            name: "Unreadable",
            addresses: ["unreadable.local:47600"],
            fingerprint: base.fingerprint
        )

        let healthyConn = ScriptedWebSocketConnection()
        let disconnectedConn = ScriptedWebSocketConnection()
        let unreadableConn = ScriptedWebSocketConnection()
        let transport = PerAddressTransport(
            queues: [
                "healthy.local": [healthyConn],
                "disconnected.local": [disconnectedConn],
                "unreadable.local": [unreadableConn],
            ]
        )
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(),
            wsTransport: transport
        )

        // Attach healthy domain and complete handshake.
        await coordinator.attachDomain(healthyRecord, credential: DomainCredential(token: "tok-healthy"))
        try await healthyConn.completeHandshake(fixture: fixture)
        while coordinator.appStore.domain(id: healthyRecord.id)?.isReachable != true {
            try Task.checkCancellation()
            await Task.yield()
        }

        // Attach disconnected domain (valid credential) and unreadable-credential domain.
        await coordinator.attachDomain(
            disconnectedRecord, credential: DomainCredential(token: "tok-disc"), connect: false)
        await coordinator.attachDomain(unreadableRecord, credential: nil, connect: false)
        coordinator.appStore.domain(id: unreadableRecord.id)?.credentialUnreadable = true

        // Respond to the healthy domain's ping (ignoring any bootstrap requests) and handshake the disconnected domain.
        let resumeTask = Task { await coordinator.resumeOnForeground() }
        let responder = Task {
            while !Task.isCancelled {
                let req = try await healthyConn.nextRequest()
                if req.method == ConnectionLivenessPolicy.pingMethod {
                    healthyConn.yield(.binary(WireFrameCodec.rpcSuccess(id: req.id, result: .object([:]))))
                    return
                }
            }
        }

        // Build matching hello payload for disconnectedRecord so its hub.id matches.
        var disconnectedHello = fixture.hello
        disconnectedHello.hub.id = disconnectedRecord.id
        disconnectedConn.yield(.opened)
        let initReq = try await disconnectedConn.nextRequest()
        disconnectedConn.yield(
            .binary(WireFrameCodec.rpcSuccess(id: initReq.id, result: try fixture.makeInitializeResultJSON()))
        )
        let helloReq = try await disconnectedConn.nextRequest()
        disconnectedConn.yield(
            .binary(try WireFrameCodec.rpcSuccess(id: helloReq.id, encodable: disconnectedHello))
        )

        try await responder.value
        await resumeTask.value

        while coordinator.appStore.domain(id: disconnectedRecord.id)?.isReachable != true {
            try Task.checkCancellation()
            await Task.yield()
        }

        #expect(await transport.dials(for: "healthy.local") == 1)
        #expect(await transport.dials(for: "disconnected.local") == 1)
        #expect(await transport.dials(for: "unreadable.local") == 0)
        #expect(coordinator.appStore.domain(id: unreadableRecord.id)?.credentialUnreadable == true)
        #expect(coordinator.appStore.domain(id: unreadableRecord.id)?.connectionState == .disconnected)

        await coordinator.client(for: healthyRecord.id)?.disconnect()
        await coordinator.client(for: disconnectedRecord.id)?.disconnect()
    }
}

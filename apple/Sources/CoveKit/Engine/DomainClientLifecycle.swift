import AgentBridgeKit
import Foundation

extension DomainClient {
    /// Resumes the connection when the app becomes active: probes a connected socket with a short
    /// `ping` and immediately tears down and redials if it fails; resets backoff and dials at once
    /// if disconnected or waiting on a recoverable reconnect.
    public func resumeOnForeground() async {
        switch connectionState {
        case .connected:
            await probeActiveConnectionOnForeground()
            await checkLAN()
        case .reconnecting(_, _, let lastFailure):
            guard credential != nil, isRecoverableFailure(lastFailure) else { return }
            await start()
        case .disconnected:
            guard credential != nil else { return }
            await start()
        case .connecting, .handshaking, .credentialRevoked, .clientOutdated, .hubOutdated:
            return
        }
    }

    private func probeActiveConnectionOnForeground() async {
        guard engine.phase == .ready, activeConnection != nil else { return }
        let generation = activeConnectionGeneration
        if let inFlight = foregroundProbeTask, foregroundProbeGeneration == generation {
            await inFlight.value
            return
        }
        foregroundProbeGeneration = generation
        let probe = Task<Void, Never> { [weak self] in
            await self?.runForegroundProbe(generation: generation)
        }
        foregroundProbeTask = probe
        await probe.value
    }

    private func runForegroundProbe(generation: UInt64) async {
        defer {
            if foregroundProbeGeneration == generation {
                foregroundProbeTask = nil
                foregroundProbeGeneration = nil
            }
        }
        do {
            _ = try await callRaw(
                method: ConnectionLivenessPolicy.pingMethod,
                params: .object([:]),
                timeoutMs: liveness.foregroundProbeTimeoutMs
            )
        } catch {
            guard !Task.isCancelled, generation == activeConnectionGeneration else { return }
            let redial = redialImmediately()
            await redial.value
        }
    }

    @discardableResult
    private func redialImmediately() -> Task<Void, Never> {
        cancelReconnectTask()
        shouldReconnect = true
        attemptCount = 0
        let task = Task<Void, Never> { [weak self] in
            await self?.performConnectOnce(preserveVisibleState: false)
        }
        reconnectTask = task
        return task
    }

    private func isRecoverableFailure(_ failure: ConnectionFailure?) -> Bool {
        switch failure {
        case nil, .network, .tlsFailed, .protocolFatal, .serverClosing:
            true
        case .fingerprintMismatch, .noAddresses, .invalidAddress, .missingCredential, .unauthorized,
            .clientOutdated, .hubOutdated, .cancelled:
            false
        }
    }

    func startWatchdog(generation: UInt64) {
        cancelWatchdogTask()
        let intervalMs = liveness.pingIntervalMs
        guard intervalMs > 0 else { return }
        if lastInboundAtMs == nil {
            lastInboundAtMs = nowMs()
        }
        let sleepFn = sleepMs
        watchdogTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await sleepFn(intervalMs)
                } catch {
                    return
                }
                guard !Task.isCancelled, let self else { return }
                let keepRunning = await self.handleWatchdogTick(generation: generation)
                if !keepRunning { return }
            }
        }
    }

    private func handleWatchdogTick(generation: UInt64) async -> Bool {
        guard generation == activeConnectionGeneration,
            engine.phase == .ready,
            activeConnection != nil
        else {
            return false
        }
        guard let lastInbound = lastInboundAtMs, nowMs() - lastInbound < liveness.deadAfterMs else {
            await handleConnectionFailure(.network("heartbeat timeout"))
            return false
        }
        let (_, outputs) = engine.sendRawRequest(
            method: ConnectionLivenessPolicy.pingMethod,
            params: .object([:])
        )
        await processEngineOutputs(outputs)
        return generation == activeConnectionGeneration && activeConnection != nil
    }

    func cancelWatchdogTask() {
        watchdogTask?.cancel()
        watchdogTask = nil
    }

    private func resetLivenessState() {
        lanWatch = nil
        cancelWatchdogTask()
        lastInboundAtMs = nil
        foregroundProbeTask?.cancel()
        foregroundProbeTask = nil
        foregroundProbeGeneration = nil
    }

    func handleTransportClosed(_ close: TransportClose) async {
        let hadForegroundProbe = foregroundProbeGeneration == activeConnectionGeneration
        activeConnectionGeneration &+= 1
        resetLivenessState()
        for socket in cancelDials() { Task { await socket.close(code: 1000, reason: nil) } }
        engine.transportClosed()
        pendingCalls.failAll(with: CoveCallError.disconnected)
        activeConnection = nil
        receiveTask = nil

        if let disposition = pendingClosingDisposition {
            pendingClosingDisposition = nil
            switch disposition {
            case .removeDomain:
                shouldReconnect = false
                await setState(.credentialRevoked)
                return
            case .reconnect:
                break
            }
        }

        switch close {
        case .normal:
            if hadForegroundProbe {
                redialImmediately()
            } else {
                await scheduleReconnectIfAllowed(lastFailure: nil)
            }
        case .tlsPinMismatch:
            await handleConnectionFailure(.fingerprintMismatch)
        case .unauthorized(let errorName):
            await handleUnauthorizedClose(errorName: errorName)
        case .network(let detail):
            await handleConnectionFailure(.network(detail), immediateReconnect: hadForegroundProbe)
        }
    }

    func handleUnauthorizedClose(errorName: String?) async {
        if errorName != nil {
            await handleConnectionFailure(.unauthorized)
            return
        }
        guard let httpTransport,
            let credential,
            let address = lastDialedAddress ?? domain.addresses.first
        else {
            await handleConnectionFailure(.unauthorized)
            return
        }
        let probeGeneration = activeConnectionGeneration
        let outcome = await AbpAuthProbe.probe(
            httpTransport: httpTransport,
            address: address,
            bearerToken: credential.token,
            pinnedFingerprint: domain.fingerprint
        )
        // If `start()`, `connectOnce()`, or `disconnect()` ran while the probe was in flight,
        // discard the stale probe result instead of disrupting the new connection.
        guard probeGeneration == activeConnectionGeneration else { return }

        switch outcome {
        case .rejected:
            await handleConnectionFailure(.unauthorized)
        case .credentialValid:
            await scheduleReconnectIfAllowed(lastFailure: nil)
        case .fingerprintMismatch:
            await handleConnectionFailure(.fingerprintMismatch)
        case .network(let detail):
            await scheduleReconnectIfAllowed(lastFailure: .network(detail))
        }
    }

    func handleConnectionFailure(_ failure: ConnectionFailure, immediateReconnect: Bool = false) async {
        let redialNow = immediateReconnect || foregroundProbeGeneration == activeConnectionGeneration
        activeAttemptPreservesState = false
        engine.transportClosed()
        pendingCalls.failAll(with: CoveCallError.disconnected)
        guard await tearDownActiveConnection() == activeConnectionGeneration else { return }

        switch failure {
        case .fingerprintMismatch, .noAddresses, .invalidAddress, .missingCredential, .cancelled:
            shouldReconnect = false
            await setState(.reconnecting(attempt: attemptCount, delayMs: 0, lastFailure: failure))
        case .unauthorized:
            shouldReconnect = false
            await setState(.credentialRevoked)
        case .clientOutdated(let minVersion):
            shouldReconnect = false
            await setState(.clientOutdated(minVersion: minVersion))
        case .hubOutdated(let supportedAPI):
            await setState(.hubOutdated(supportedAPI: supportedAPI))
            scheduleBackoffTimerIfAllowed(preserveVisibleState: true)
        case .network, .tlsFailed, .protocolFatal, .serverClosing:
            if redialNow {
                redialImmediately()
            } else {
                await scheduleReconnectIfAllowed(lastFailure: failure)
            }
        }
    }

    func scheduleReconnectIfAllowed(lastFailure: ConnectionFailure?) async {
        guard shouldReconnect else {
            await setState(.reconnecting(attempt: attemptCount, delayMs: 0, lastFailure: lastFailure))
            return
        }

        attemptCount += 1
        let delay = backoff.delayMs(attempt: attemptCount, jitterFactor: jitterSource())
        await setState(.reconnecting(attempt: attemptCount, delayMs: delay, lastFailure: lastFailure))
        scheduleReconnectTask(delayMs: delay, preserveVisibleState: false)
    }

    func scheduleBackoffTimerIfAllowed(preserveVisibleState: Bool = false) {
        guard shouldReconnect else { return }
        attemptCount += 1
        let delay = backoff.delayMs(attempt: attemptCount, jitterFactor: jitterSource())
        scheduleReconnectTask(delayMs: delay, preserveVisibleState: preserveVisibleState)
    }

    func scheduleReconnectTask(delayMs delay: Int, preserveVisibleState: Bool) {
        let sleepFn = sleepMs
        cancelReconnectTask()
        reconnectTask = Task { [weak self] in
            do {
                try await sleepFn(delay)
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            await self?.performConnectOnce(preserveVisibleState: preserveVisibleState)
        }
    }

    func makeCallTimeoutTask(for requestID: RequestID, timeoutMs: Int) -> Task<Void, Never>? {
        guard timeoutMs > 0 else { return nil }
        let sleepFn = sleepMs
        return Task { [weak self] in
            do {
                try await sleepFn(timeoutMs)
            } catch {
                return
            }
            guard !Task.isCancelled else { return }
            await self?.timeoutPendingCall(requestID)
        }
    }

    func timeoutPendingCall(_ requestID: RequestID) {
        pendingCalls.fail(requestID, with: CoveCallError.timedOut)
    }

    func tearDownActiveConnection() async -> UInt64 {
        // Bump generation BEFORE closing so any `.closed(.normal)` buffered on the stream is dropped.
        activeConnectionGeneration &+= 1
        let generation = activeConnectionGeneration
        resetLivenessState()
        let sockets = cancelDials()
        if activeConnection != nil {
            engine.transportClosed()
            pendingCalls.failAll(with: CoveCallError.disconnected)
        }
        let connection = activeConnection
        activeConnection = nil
        receiveTask?.cancel()
        receiveTask = nil
        for socket in sockets { await socket.close(code: 1000, reason: nil) }
        await connection?.close(code: 1000, reason: nil)
        return generation
    }

    func cancelReconnectTask() {
        reconnectTask?.cancel()
        reconnectTask = nil
    }
}

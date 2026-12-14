import AgentBridgeKit
import Foundation

extension DomainClient {
    func handleTransportClosed(_ close: TransportClose) async {
        activeConnectionGeneration &+= 1
        engine.transportClosed()
        pendingCalls.failAll(with: CoveCallError.disconnected)
        activeConnection = nil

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
            await scheduleReconnectIfAllowed(lastFailure: nil)
        case .tlsPinMismatch:
            await handleConnectionFailure(.fingerprintMismatch)
        case .unauthorized(let errorName):
            await handleUnauthorizedClose(errorName: errorName)
        case .network(let detail):
            await handleConnectionFailure(.network(detail))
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

    func handleConnectionFailure(_ failure: ConnectionFailure) async {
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
            await scheduleReconnectIfAllowed(lastFailure: failure)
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

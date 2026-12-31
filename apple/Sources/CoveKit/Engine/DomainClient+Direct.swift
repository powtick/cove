import Foundation

#if canImport(Network)
    import Network
#endif

/// Cancelling the delay releases the relay immediately. A cancelled dial always checks its own cancellation afterwards.
func relayDelay(_ enabled: Bool, sleep: @escaping DomainClient.SleepFunction) -> Task<Void, Never>? {
    guard enabled else { return nil }
    return Task {
        do { try await sleep(SharedConstants.relayDelayMs) } catch { return }
    }
}

extension DomainClient {
    struct Recovery {
        var foreground = true
        var timer: Task<Void, Never>?
        #if canImport(Network)
            var changes: Task<Void, Never>?
        #endif
        var probe: Task<Bool, Never>?
        var busy = 0
        var ready = false
        var switched: Int?
        var delay = SharedConstants.directRecheckMs
        var until = 0
    }

    func setForeground(_ active: Bool) {
        recovery.foreground = active
        if active {
            watchDirect()
            Task { await checkDirect() }
        } else {
            stopDirect()
        }
    }

    func stopDirect() {
        recovery.timer?.cancel()
        recovery.timer = nil
        #if canImport(Network)
            recovery.changes?.cancel()
            recovery.changes = nil
        #endif
        recovery.probe?.cancel()
        recovery.probe = nil
        recovery.ready = false
    }

    func watchDirect() {
        guard recovery.foreground, recovery.timer == nil, let currentAddress, currentAddress == domain.relayAddr,
            domain.dialAddresses.count > 1, httpTransport != nil
        else { return }
        if let switched = recovery.switched {
            let now = nowMs()
            if now - switched < SharedConstants.directStableMs {
                recovery.delay = min(recovery.delay * 2, SharedConstants.directBackoffMaxMs)
                recovery.until = now + recovery.delay
            } else {
                recovery.delay = SharedConstants.directRecheckMs
            }
            recovery.switched = nil
        }
        recovery.timer = Task { [weak self, sleepMs] in
            while !Task.isCancelled {
                do { try await sleepMs(SharedConstants.directRecheckMs) } catch { return }
                guard let self, !Task.isCancelled else { return }
                Task { await self.checkDirect() }
            }
        }
        #if canImport(Network)
            guard transport is URLSessionWebSocketTransport else { return }
            recovery.changes = Task { [weak self] in
                let monitor = NWPathMonitor()
                let (stream, sink) = AsyncStream.makeStream(of: Void.self)
                monitor.pathUpdateHandler = { _ in sink.yield(()) }
                monitor.start(queue: DispatchQueue(label: "cove.direct"))
                defer { monitor.cancel() }
                for await _ in stream.dropFirst() { Task { [weak self] in await self?.checkDirect() } }
            }
        #endif
    }

    func checkDirect() async {
        guard recovery.timer != nil, recovery.probe == nil, let httpTransport else { return }
        let probe = Task { [domain] in await HubAuthClient(transport: httpTransport).directAvailable(domain) }
        recovery.probe = probe
        let timeout = Task { [sleepMs] in
            do { try await sleepMs(SharedConstants.relayDelayMs) } catch { return }
            probe.cancel()
        }
        let success = await probe.value
        timeout.cancel()
        guard recovery.probe == probe else { return }
        recovery.probe = nil
        recovery.ready = success && !probe.isCancelled
        await reconnectIfIdle()
    }

    func beginTransfer() { recovery.busy += 1 }
    func endTransfer() {
        recovery.busy -= 1
        if recovery.busy == 0 && recovery.ready { Task { await reconnectIfIdle() } }
    }

    private func reconnectIfIdle() async {
        guard recovery.ready, recovery.busy == 0, nowMs() >= recovery.until,
            engine.phase == .ready, pendingClosingDisposition == nil
        else { return }
        recovery.switched = nowMs()
        await performConnectOnce(preserveVisibleState: false)
    }
}

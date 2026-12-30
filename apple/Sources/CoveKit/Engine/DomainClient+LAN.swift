import Foundation

#if canImport(Network)
    import Network
#endif

/// Cancelling the delay releases the relay immediately. A cancelled dial always checks its own cancellation afterwards.
func relayDelay(_ enabled: Bool, sleep: @escaping DomainClient.SleepFunction) -> Task<Void, Never>? {
    guard enabled else { return nil }
    return Task {
        do { try await sleep(SharedConstants.lanConnectMs) } catch { return }
    }
}

extension DomainClient {
    /// Only keep a network watcher while a configured LAN route is missing.
    final class LANWatch: Sendable {
        let timer: Task<Void, Never>
        #if canImport(Network)
            let monitor = NWPathMonitor()
            let updates: Task<Void, Never>
        #endif

        init(_ client: DomainClient, sleep: @escaping SleepFunction, observe: Bool) {
            timer = Task { [weak client] in
                while !Task.isCancelled {
                    do { try await sleep(SharedConstants.lanRecheckMs) } catch { return }
                    guard !Task.isCancelled, let client else { return }
                    await client.recheckLAN()
                }
            }
            #if canImport(Network)
                let (changes, continuation) = AsyncStream.makeStream(of: Void.self)
                updates = Task { [weak client] in
                    for await _ in changes.dropFirst() {
                        guard let client else { return }
                        await client.checkLAN()
                    }
                }
                if observe {
                    monitor.pathUpdateHandler = { _ in continuation.yield(()) }
                    monitor.start(queue: DispatchQueue(label: "cove.lan"))
                } else {
                    continuation.finish()
                }
            #endif
        }

        deinit {
            timer.cancel()
            #if canImport(Network)
                updates.cancel()
                monitor.cancel()
            #endif
        }
    }

    var lanAddress: String? {
        guard activeConnection != nil, domain.lanFirst == true, let addr = domain.dialAddresses.first,
            addr != lastDialedAddress, httpTransport != nil
        else { return nil }
        return addr
    }

    var canMoveToLAN: Bool {
        engine.phase == .ready && pendingClosingDisposition == nil && pendingFork == nil
            && terminals.isEmpty && pendingCalls.isEmpty && foregroundProbeGeneration == nil
    }

    func watchLAN() {
        guard lanAddress != nil else {
            lanWatch = nil
            return
        }
        guard lanWatch == nil else { return }
        #if canImport(Network)
            let observe = transport is URLSessionWebSocketTransport
        #else
            let observe = false
        #endif
        lanWatch = LANWatch(self, sleep: sleepMs, observe: observe)
    }

    private func recheckLAN() async {
        guard activeConnection != nil, !Task.isCancelled else { return }
        // An unresponsive candidate must not prevent the next check. Keep serving on the relay.
        for socket in cancelDials() { Task { await socket.close(code: 1000, reason: nil) } }
        await checkLAN()
    }

    func checkLAN() async {
        guard !checkingLAN, let addr = lanAddress, let httpTransport, let credential, dials.isEmpty,
            canMoveToLAN
        else { return }
        checkingLAN = true
        defer { checkingLAN = false }
        let generation = activeConnectionGeneration
        let request = HTTPRequest(method: "GET", path: "/healthz")
        guard
            let response = try? await httpTransport.send(request, address: addr, pinnedFingerprint: domain.fingerprint),
            response.statusCode == 200,
            (try? JSONDecoder().decode([String: String].self, from: response.body))?["status"] == "ok",
            !Task.isCancelled, generation == activeConnectionGeneration, addr == lanAddress,
            canMoveToLAN, self.credential == credential
        else { return }
        beginDials([addr], credential: credential, generation: generation)
    }
}

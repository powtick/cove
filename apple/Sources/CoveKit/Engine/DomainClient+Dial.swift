import AgentBridgeKit
import Foundation

extension DomainClient {
    /// The candidate's engine is a value copy. Until hello succeeds, no candidate can publish
    /// deltas, resubscribe sessions, or mutate another connection's decoder or pending calls.
    struct Dial {
        var engine: DomainEngine
        var task: Task<Void, Never>
        var socket: (any WebSocketConnection)?
    }

    enum Rejection {
        case failure(ConnectionFailure)
        case closed(TransportClose)

        var rank: Int {
            switch self {
            case .closed(.unauthorized), .failure(.unauthorized), .failure(.clientOutdated), .failure(.hubOutdated): 4
            case .closed(.tlsPinMismatch), .failure(.fingerprintMismatch): 3
            case .failure(.protocolFatal): 2
            case .failure(.invalidAddress): 0
            default: 1
            }
        }
    }

    func beginDials(_ addresses: [String], credential: DomainCredential, generation: UInt64) {
        let pin = domain.fingerprint
        let hub = domain.id
        let probe = addresses.count > 1 ? httpTransport.map { HubAuthClient(transport: $0) } : nil
        dialOrder = addresses
        let delay = relayDelay(domain.lanFirst == true && addresses.count > 1, sleep: sleepMs)
        relayWait = delay
        for (index, address) in addresses.enumerated() {
            let task = Task { [weak self, transport] in
                do {
                    if index != 0 { await delay?.value }
                    try Task.checkCancellation()
                    guard let url = HubAddress.webSocketURL(address: address) else {
                        throw ConnectionFailure.invalidAddress(address)
                    }
                    if let probe {
                        let info = try await probe.info(at: address, fingerprint: pin)
                        guard info.hubID == hub else { throw ConnectionFailure.protocolFatal(HubAddress.wrongHub) }
                    }
                    try Task.checkCancellation()
                    let socket = try await transport.connect(
                        url: url, bearerToken: credential.token, pinnedFingerprint: pin)
                    guard await self?.register(socket, address: address, generation: generation) == true else {
                        await socket.close(code: 1000, reason: nil)
                        return
                    }
                    for await event in socket.events {
                        guard !Task.isCancelled, let self else { break }
                        await self.receive(event, address: address, generation: generation)
                        if case .closed = event { return }
                    }
                    if !Task.isCancelled {
                        await self?.receive(.closed(.normal), address: address, generation: generation)
                    }
                } catch {
                    let failure: ConnectionFailure
                    if case HubAuthError.fingerprintMismatch = error {
                        failure = .fingerprintMismatch
                    } else {
                        failure = error as? ConnectionFailure ?? .network(String(describing: error))
                    }
                    await self?.reject(address, .failure(failure), generation: generation)
                }
            }
            var candidate = engine
            if activeConnection != nil { candidate.transportClosed() }
            dials[address] = Dial(engine: candidate, task: task)
        }
    }

    private func register(_ socket: any WebSocketConnection, address: String, generation: UInt64) -> Bool {
        guard !Task.isCancelled, generation == activeConnectionGeneration, dials[address] != nil else { return false }
        dials[address]?.socket = socket
        return true
    }

    private func receive(_ event: TransportEvent, address: String, generation: UInt64) async {
        guard !Task.isCancelled, generation == activeConnectionGeneration else { return }
        if activeConnection != nil, lastDialedAddress == address {
            switch event {
            case .binary(let data):
                lastInboundAtMs = nowMs()
                await processEngineOutputs(engine.receive(data))
            case .closed(let close): await handleTransportClosed(close)
            case .opened: break
            }
            return
        }
        guard let socket = dials[address]?.socket else { return }
        let outputs: [DomainEngineOutput]
        switch event {
        case .opened:
            if activeConnection == nil && !activeAttemptPreservesState { await setState(.handshaking) }
            guard generation == activeConnectionGeneration else { return }
            outputs = dials[address]?.engine.transportOpened() ?? []
        case .binary(let bytes):
            outputs = dials[address]?.engine.receive(bytes) ?? []
        case .closed(let close):
            await reject(address, .closed(close), generation: generation)
            return
        }

        for (offset, output) in outputs.enumerated() {
            guard generation == activeConnectionGeneration, dials[address] != nil else { return }
            let failure: ConnectionFailure
            switch output {
            case .send(let data, _):
                do {
                    try await socket.send(data)
                    continue
                } catch { failure = .network(String(describing: error)) }
            case .connected(let hello):
                guard hello.hub.id == domain.id else {
                    await reject(address, .failure(.protocolFatal(HubAddress.wrongHub)), generation: generation)
                    return
                }
                if let previous = activeConnection {
                    guard canMoveToLAN, address == lanAddress else {
                        await reject(address, .failure(.cancelled), generation: generation)
                        return
                    }
                    receiveTask?.cancel()
                    Task { await previous.close(code: 1000, reason: nil) }
                }
                guard let winner = dials.removeValue(forKey: address) else { return }
                activeConnection = socket
                receiveTask = winner.task
                lastDialedAddress = address
                engine = winner.engine
                let losers = cancelDials()
                for loser in losers { Task { await loser.close(code: 1000, reason: nil) } }
                watchLAN()
                await rememberRoute(address)
                guard generation == activeConnectionGeneration else { return }
                await processEngineOutputs(Array(outputs[offset...]))
                return
            case .clientOutdated(let version): failure = .clientOutdated(minVersion: version)
            case .hubOutdated(let supported): failure = .hubOutdated(supportedAPI: supported)
            case .handshakeFailed(let error):
                failure = error.isCredentialRejection ? .unauthorized : .protocolFatal(error.message)
            case .protocolFailure(let detail): failure = .protocolFatal(detail)
            default: continue
            }
            await reject(address, .failure(failure), generation: generation)
            return
        }
    }

    private func reject(_ address: String, _ rejection: Rejection, generation: UInt64) async {
        guard !Task.isCancelled, generation == activeConnectionGeneration,
            let rejected = dials.removeValue(forKey: address)
        else {
            return
        }
        if address == dialOrder.first { relayWait?.cancel() }
        rejections[address] = rejection
        if let socket = rejected.socket { await socket.close(code: 1000, reason: nil) }
        guard generation == activeConnectionGeneration, dials.isEmpty, activeConnection == nil else { return }
        // Tie-break in dispatch order, independently of the order network callbacks arrived.
        let failures = dialOrder.compactMap { address in rejections[address].map { (address, $0) } }
        guard let (failed, reason) = failures.max(by: { $0.1.rank < $1.1.rank }) else { return }
        rejections.removeAll()
        lastDialedAddress = failed
        switch reason {
        case .failure(let failure): await handleConnectionFailure(failure)
        case .closed(let close): await handleTransportClosed(close)
        }
    }

    func cancelDials() -> [any WebSocketConnection] {
        for dial in dials.values { dial.task.cancel() }
        relayWait?.cancel()
        relayWait = nil
        let sockets = dials.values.compactMap(\.socket)
        dials.removeAll()
        dialOrder.removeAll()
        rejections.removeAll()
        return sockets
    }

    func rememberRoute(_ address: String) async {
        guard domain.preferredAddress != address, domain.dialAddresses.contains(address) else { return }
        domain.remember(address)
        await onEvent(.preferredAddress(address, fingerprint: domain.fingerprint))
    }
}

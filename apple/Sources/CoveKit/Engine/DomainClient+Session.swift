import AgentBridgeKit
import Foundation

extension DomainClient {
    private static let closedDetailLimit = 8

    /// Calls a typed ABP-native ``Command`` and decodes its JSON-RPC result.
    ///
    /// Routes through ``DomainEngine/sendRawRequest(method:params:)`` so `ClientEngine` tracks
    /// `session/subscribe`, `session/history` and `session/turn` state automatically.
    public func callABP<Result: Decodable & Sendable>(
        _ command: Command,
        timeoutMs: Int = 30_000
    ) async throws -> Result {
        let params: JSONValue
        do {
            let encoded = try JSONValue(encoding: command)
            params = encoded["params"] ?? .object([:])
        } catch {
            throw CoveCallError.encodingFailed(String(describing: error))
        }

        let raw = try await callRaw(method: command.method, params: params, timeoutMs: timeoutMs)
        do {
            return try raw.decode(as: Result.self)
        } catch {
            throw CoveCallError.decodingFailed(String(describing: error))
        }
    }

    /// Calls an ABP-native ``Command`` whose result is an empty object (`{}`).
    public func callABPVoid(
        _ command: Command,
        timeoutMs: Int = 30_000
    ) async throws {
        let _: EmptyResult = try await callABP(command, timeoutMs: timeoutMs)
    }

    /// Queries ABP `hosts/list` to retrieve per-host bridge capabilities and launch agent configs.
    public func listHosts(timeoutMs: Int = 30_000) async throws -> [HostInfo] {
        let result: HostsListResult = try await callABP(.hostsList(HostsListParams()), timeoutMs: timeoutMs)
        return result.hosts
    }

    /// Reads the latest transient ABP ``SessionStatus`` for a subscribed session.
    public func sessionStatus(for sessionID: String) -> SessionStatus? {
        engine.abp.status(sessionID)
    }

    /// Reads all active `stream.delta@1` text buffers for items in a subscribed session.
    public func streamedItemTexts(for sessionID: String) -> [String: StreamedText] {
        guard let snapshot = engine.abp.session(sessionID) else { return [:] }
        var out: [String: StreamedText] = [:]
        for item in snapshot.items {
            if let streamed = engine.abp.streamText(session: sessionID, item: item.id) {
                out[item.id] = streamed
            }
        }
        return out
    }

    func isSessionSynced(_ sessionID: String) -> Bool {
        engine.abp.isSessionSynced(sessionID)
    }

    /// Reads the cached snapshot, activity and streamed fields in one actor hop.
    func sessionPresentationInputs(for sessionID: String) -> (
        snapshot: SessionSnapshot?, status: SessionStatus?, streamed: [String: StreamedText], synced: Bool
    ) {
        if let live = sessionSnapshot(for: sessionID) {
            return (
                snapshot: live, status: sessionStatus(for: sessionID), streamed: streamedItemTexts(for: sessionID),
                synced: isSessionSynced(sessionID)
            )
        }
        return (snapshot: closedDetailSnapshot(for: sessionID), status: nil, streamed: [:], synced: false)
    }

    private func closedDetailSnapshot(for sessionID: String) -> SessionSnapshot? {
        closedDetailSnapshots.last { $0.session.id == sessionID }
    }

    func subscribeToDetail(sessionID: String, owner: ObjectIdentifier, tailTurns: Int) async throws -> SubscribeResult {
        detailOwners[sessionID] = owner
        // A quick reopen may paint from memory while the previous view's unsubscribe is still on the wire.
        if let closing = detailCloseJobs[sessionID] { await closing.value }
        guard detailOwners[sessionID] == owner else { throw CancellationError() }
        if sessionSnapshot(for: sessionID) == nil, let saved = closedDetailSnapshot(for: sessionID) {
            engine.restoreSession(saved)
        }
        let cursor = sessionCursor(for: sessionID)
        let params = SubscribeParams(session: sessionID, after: cursor, tailTurns: tailTurns)
        let result: SubscribeResult = try await callABP(.sessionSubscribe(params))
        guard detailOwners[sessionID] == owner else { throw CancellationError() }
        closedDetailSnapshots.removeAll { $0.session.id == sessionID }
        return result
    }

    /// api.md §5: after a reconnect, every session still open on screen subscribes again from the last cursor
    /// it applied, so the page goes on with what happened while the hub was away. Not awaited: this runs on the
    /// connection's read path, which the replies arrive on.
    func resubscribeOpenSessions() {
        for sessionID in detailOwners.keys where detailCloseJobs[sessionID] == nil {
            guard let cursor = sessionCursor(for: sessionID) else { continue }
            let params = SubscribeParams(session: sessionID, after: cursor, tailTurns: 20)
            Task { _ = try? await self.callABP(.sessionSubscribe(params)) as SubscribeResult }
        }
    }

    func unsubscribeFromDetail(sessionID: String, owner: ObjectIdentifier) async {
        guard detailOwners[sessionID] == owner else { return }
        detailOwners.removeValue(forKey: sessionID)
        if let closing = detailCloseJobs[sessionID] {
            await closing.value
            return
        }
        if let live = sessionSnapshot(for: sessionID) {
            closedDetailSnapshots.removeAll { $0.session.id == sessionID }
            closedDetailSnapshots.append(live)
            if closedDetailSnapshots.count > Self.closedDetailLimit { closedDetailSnapshots.removeFirst() }
        }
        let closing = Task<Void, Never> {
            try? await callABPVoid(.sessionUnsubscribe(SessionUnsubscribeParams(session: sessionID)))
        }
        detailCloseJobs[sessionID] = closing
        await closing.value
        detailCloseJobs.removeValue(forKey: sessionID)
    }

    /// Returns the hub connection info needed for HTTPS file upload and download requests.
    public func fileTransferContext() async throws -> (address: String, bearerToken: String, fingerprint: Fingerprint)?
    {
        guard let credential, let first = domain.dialAddresses.first else { return nil }
        let address: String
        let pin = domain.fingerprint
        let generation = activeConnectionGeneration
        if domain.dialAddresses.count > 1 {
            guard let httpTransport else { throw FileTransferError.noAddresses }
            do {
                address = try await HubAuthClient(transport: httpTransport).route(for: domain)
            } catch { throw FileTransferError.network(String(describing: error)) }
            try Task.checkCancellation()
            guard generation == activeConnectionGeneration, domain.dialAddresses.contains(address) else {
                throw FileTransferError.noAddresses
            }
            await rememberRoute(address)
        } else {
            address = first
        }
        guard domain.fingerprint == pin, self.credential == credential, generation == activeConnectionGeneration else {
            throw FileTransferError.noAddresses
        }
        return (address, credential.token, pin)
    }
}

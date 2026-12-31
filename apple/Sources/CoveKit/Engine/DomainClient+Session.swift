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
                snapshot: visibleHistory(live), status: sessionStatus(for: sessionID),
                streamed: streamedItemTexts(for: sessionID),
                synced: isSessionSynced(sessionID)
            )
        }
        return (
            snapshot: closedDetailSnapshot(for: sessionID).map(visibleHistory), status: nil, streamed: [:],
            synced: false
        )
    }

    /// Confirm can arrive on either side of reset. Keep the engine's cursor and full window intact
    /// for reconnect and resubscription, hiding only the removed turns of that epoch in the meantime.
    func confirmRewind(_ params: SessionRewindParams, epoch: Int, removed: Set<String>) async throws {
        let _: JSONValue = try await callABP(.sessionRewind(params))
        let snapshot = sessionSnapshot(for: params.session) ?? closedDetailSnapshot(for: params.session)
        if snapshot?.cursor.epoch == epoch {
            confirmedRewinds[params.session] = (epoch, removed)
        }
    }

    private func visibleHistory(_ snapshot: SessionSnapshot) -> SessionSnapshot {
        let id = snapshot.session.id
        guard let rewind = confirmedRewinds[id] else { return snapshot }
        guard snapshot.cursor.epoch == rewind.epoch else {
            confirmedRewinds[id] = nil
            return snapshot
        }
        var visible = snapshot
        visible.turns.removeAll { rewind.removed.contains($0.id) }
        visible.items.removeAll { rewind.removed.contains($0.turn) }
        visible.interactions.removeAll { rewind.removed.contains($0.turn) }
        visible.folds?.removeAll { rewind.removed.contains($0.turn) }
        return visible
    }

    /// Register the copied window before navigation can open the child, even if its list row arrives later.
    func confirmFork(_ params: SessionForkParams, kept: Int) async throws -> String? {
        let result: JSONValue = try await callABP(.sessionFork(params))
        guard let id = result["session"]?["id"]?.stringValue else { return nil }
        pendingFork = (id, kept)
        return id
    }

    private func snapshotTail(_ count: Int) -> Int {
        min(SharedConstants.sessionTailMax, max(SharedConstants.sessionTailTurns, count))
    }

    func resyncDetail(sessionID: String, after: Cursor?) async throws {
        let loaded = sessionSnapshot(for: sessionID)?.turns.count ?? 0
        let params = SubscribeParams(session: sessionID, after: after, tailTurns: snapshotTail(loaded))
        let _: SubscribeResult = try await callABP(.sessionSubscribe(params))
    }

    private func closedDetailSnapshot(for sessionID: String) -> SessionSnapshot? {
        closedDetailSnapshots.last { $0.session.id == sessionID }
    }

    struct DetailSubscription: Sendable {
        // Allow one automatic retry per subscription. A successful reply resets the limit.
        static let attemptLimit = 2

        let owner: ObjectIdentifier
        let tailTurns: Int
        let onResume: @Sendable (Result<SubscribeResult, any Error>) async -> Void
        var generation: UInt64?
        var opened = false
        var attemptsLeft = attemptLimit
    }

    /// A nil reply leaves the page registered until the handshake completes.
    func subscribeToDetail(
        sessionID: String, owner: ObjectIdentifier, tailTurns: Int,
        onResume: @escaping @Sendable (Result<SubscribeResult, any Error>) async -> Void = { _ in }
    ) async throws -> SubscribeResult? {
        detailOwners[sessionID] = DetailSubscription(owner: owner, tailTurns: tailTurns, onResume: onResume)
        // A quick reopen may paint from memory while the previous view's unsubscribe is still on the wire.
        if let closing = detailCloseJobs[sessionID] { await closing.value }
        return try await requestDetail(sessionID: sessionID, owner: owner)?.get()
    }

    private func requestDetail(sessionID: String, owner: ObjectIdentifier) async -> Result<SubscribeResult, any Error>?
    {
        guard var detail = detailOwners[sessionID], detail.owner == owner else { return nil }
        // A page opened during the connected callback can meet the reconnect pass on the same socket.
        let generation = activeConnectionGeneration
        guard detail.generation != generation else { return nil }
        if sessionSnapshot(for: sessionID) == nil, let saved = closedDetailSnapshot(for: sessionID) {
            engine.restoreSession(saved)
        }
        guard engine.phase == .ready, activeConnection != nil else { return nil }
        detail.generation = generation
        while detail.attemptsLeft > 0 {
            detail.attemptsLeft -= 1
            detailOwners[sessionID] = detail
            let saved = sessionSnapshot(for: sessionID)
            let kept = pendingFork?.session == sessionID ? pendingFork?.turns ?? 0 : 0
            let params = SubscribeParams(
                session: sessionID, after: saved?.cursor,
                tailTurns: snapshotTail(max(detail.tailTurns, saved?.turns.count ?? 0, kept)))
            let reply: Result<SubscribeResult, any Error>
            do {
                reply = .success(try await callABP(.sessionSubscribe(params)))
            } catch {
                reply = .failure(error)
            }
            guard detailOwners[sessionID]?.owner == owner, detailOwners[sessionID]?.generation == generation
            else { return nil }
            switch reply {
            case .success:
                if pendingFork?.session == sessionID { pendingFork = nil }
                detailOwners[sessionID]?.opened = true
                detailOwners[sessionID]?.attemptsLeft = DetailSubscription.attemptLimit
                closedDetailSnapshots.removeAll { $0.session.id == sessionID }
            case .failure(let call as CoveCallError) where call.isConnectionLoss && detail.attemptsLeft > 0:
                // The same socket won't get another connected event.
                if generation == activeConnectionGeneration { continue }
                return nil
            case .failure:
                // A failed refresh leaves an open page eligible for the next connection.
                detailOwners[sessionID]?.attemptsLeft = detail.opened ? DetailSubscription.attemptLimit : 0
            }
            return reply
        }
        return nil
    }

    /// Reconnect resumes a cursor or completes a first open. Never await a reply on the socket's read path.
    func resubscribeOpenSessions() {
        for (sessionID, detail) in detailOwners where detailCloseJobs[sessionID] == nil && detail.attemptsLeft > 0 {
            Task {
                if let reply = await requestDetail(sessionID: sessionID, owner: detail.owner) {
                    await detail.onResume(reply)
                }
            }
        }
    }

    func unsubscribeFromDetail(sessionID: String, owner: ObjectIdentifier) async {
        guard detailOwners[sessionID]?.owner == owner else { return }
        detailOwners.removeValue(forKey: sessionID)
        if let closing = detailCloseJobs[sessionID] {
            await closing.value
            return
        }
        if let live = sessionSnapshot(for: sessionID) {
            closedDetailSnapshots.removeAll { $0.session.id == sessionID }
            closedDetailSnapshots.append(live)
            if closedDetailSnapshots.count > Self.closedDetailLimit {
                confirmedRewinds[closedDetailSnapshots.removeFirst().session.id] = nil
            }
        }
        let closing = Task<Void, Never> {
            try? await callABPVoid(.sessionUnsubscribe(SessionUnsubscribeParams(session: sessionID)))
        }
        detailCloseJobs[sessionID] = closing
        await closing.value
        detailCloseJobs.removeValue(forKey: sessionID)
    }

    /// Where the open connection runs. Every request of the domain goes there until that connection ends and the
    /// next one has found an address; nil while there is none.
    public var currentAddress: String? { activeConnection == nil ? nil : lastDialedAddress }

    /// Returns the hub connection info needed for HTTPS file upload and download requests. An address is looked for
    /// only while no connection is open.
    public func fileTransferContext() async throws -> (address: String, bearerToken: String, fingerprint: Fingerprint)?
    {
        guard let credential, let first = domain.dialAddresses.first else { return nil }
        if let currentAddress { return (currentAddress, credential.token, domain.fingerprint) }
        let address: String
        let pin = domain.fingerprint
        let generation = activeConnectionGeneration
        if domain.dialAddresses.count > 1 {
            guard let httpTransport else { throw FileTransferError.noAddresses }
            do {
                address = try await HubAuthClient(transport: httpTransport, sleepMs: sleepMs).route(for: domain)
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

import Foundation

extension AppCoordinator {
    /// Toggles `device_resources` live sampling (`true` = 5s while viewing Devices, `false` = 60s otherwise).
    public func setDeviceResourcesLive(_ live: Bool, domainID: String) async {
        guard let runtime = runtimes[domainID], liveResourceDomainIDs.contains(domainID) != live else { return }
        if live { liveResourceDomainIDs.insert(domainID) } else { liveResourceDomainIDs.remove(domainID) }
        await runtime.client.watch([(key: TopicKey(topic: .deviceResources), after: nil, live: live)])
    }

    public func createNodeJoin(domainID: String) async throws -> NodeCreateJoinResult {
        guard let client = client(for: domainID) else { throw CoveCallError.notConnected }
        return try await client.call(CoveOps.nodeCreateJoin, .init(requestID: UUIDv7.generate()))
    }

    public func removeNode(domainID: String, deviceID: String) async throws {
        guard let client = client(for: domainID) else { throw CoveCallError.notConnected }
        // The devices delta preserves any client roles belonging to the same physical device.
        _ = try await client.call(CoveOps.nodeRemove, .init(requestID: UUIDv7.generate(), device: deviceID))
    }

    /// Starts a release check now; progress and the result arrive on the `domain` subscription.
    public func checkUpdates(domainID: String) async throws {
        guard let runtime = runtimes[domainID] else { throw CoveCallError.notConnected }
        do {
            _ = try await runtime.client.call(CoveOps.updateCheck, Empty())
        } catch {
            if runtimes[domainID] === runtime { runtime.startRefetch(for: TopicKey(topic: .domain)) }
            throw error
        }
    }

    public func startUpdate(domainID: String, version: String) async throws {
        try await updateRound(domainID: domainID) { client in
            try await client.call(CoveOps.updateStart, .init(requestID: UUIDv7.generate(), version: version)).round
        }
    }

    /// The hub chooses which targets are still behind.
    public func retryUpdate(domainID: String) async throws {
        try await updateRound(domainID: domainID) { client in
            try await client.call(CoveOps.updateRetry, .init(requestID: UUIDv7.generate())).round
        }
    }

    private func updateRound(domainID: String, request: (DomainClient) async throws -> UpdateRound) async throws {
        guard let runtime = runtimes[domainID], let info = runtime.model.domainInfo else {
            throw CoveCallError.notConnected
        }
        let round: UpdateRound
        do {
            round = try await request(runtime.client)
        } catch {
            if runtimes[domainID] === runtime { runtime.startRefetch(for: TopicKey(topic: .domain)) }
            throw error
        }
        // Keep progress and metadata received while the request was in flight.
        guard runtimes[domainID] === runtime, var latest = runtime.model.domainInfo,
            latest.update.round == info.update.round
        else { return }
        latest.update.round = round
        runtime.model.replaceDomain(latest, cursor: nil)
    }

    /// Renames a physical device in a domain using optimistic `version` (`_cove/device/rename`).
    @discardableResult
    public func renameDevice(domainID: String, deviceID: String, to name: String) async throws -> Device {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CoveCallError.encodingFailed("Device name must not be empty")
        }
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        guard let existing = runtime.model.devices[deviceID] else {
            throw CoveCallError.rpc(CoveRPCError(code: -32002, message: "Device not found"))
        }
        let result = try await runtime.client.call(
            CoveOps.deviceRename,
            DeviceRenameParams(device: deviceID, name: trimmed, version: existing.version)
        )
        runtime.model.upsertDevice(result.device)
        return result.device
    }

    /// Renames a domain on the hub (`_cove/domain/rename`) and updates local metadata.
    @discardableResult
    public func renameDomain(domainID: String, to name: String) async throws -> Domain {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CoveCallError.encodingFailed("Domain name must not be empty")
        }
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        let result = try await runtime.client.call(
            CoveOps.domainRename,
            DomainRenameParams(name: trimmed)
        )
        runtime.model.replaceDomain(result.domain, cursor: nil)
        await runtime.syncHubMetadata(result.domain)
        return result.domain
    }

    /// Updates a domain's automatic backup settings using optimistic `version` (`_cove/domain/update_settings`).
    @discardableResult
    public func updateBackupSettings(domainID: String, settings: BackupSettings) async throws -> Domain {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        guard let version = runtime.model.domainInfo?.settings.backup.version else {
            throw CoveCallError.rpc(CoveRPCError(code: -32002, message: "Domain settings unavailable"))
        }
        let result = try await runtime.client.call(
            CoveOps.domainUpdateSettings,
            .backup(DomainUpdateSettingsParams.Backup(value: settings, version: version))
        )
        runtime.model.replaceDomain(result.domain, cursor: nil)
        await runtime.syncHubMetadata(result.domain)
        return result.domain
    }

    /// Updates a domain's connection & attachment settings using optimistic `version` (`_cove/domain/update_settings`).
    @discardableResult
    public func updateConnectionSettings(domainID: String, settings: ConnectionSettings) async throws -> Domain {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        guard let version = runtime.model.domainInfo?.settings.connection.version else {
            throw CoveCallError.rpc(CoveRPCError(code: -32002, message: "Domain settings unavailable"))
        }
        let result = try await runtime.client.call(
            CoveOps.domainUpdateSettings,
            .connection(DomainUpdateSettingsParams.Connection(value: settings, version: version))
        )
        runtime.model.replaceDomain(result.domain, cursor: nil)
        await runtime.syncHubMetadata(result.domain)
        return result.domain
    }

    /// Starts an immediate hub backup (`_cove/backup/run`); records `result_unknown` without auto-replaying.
    @discardableResult
    public func runBackup(domainID: String, requestID: String = UUIDv7.generate()) async throws -> Domain? {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        unknownRequest = nil
        do {
            let result = try await runtime.client.call(
                CoveOps.backupRun,
                BackupRunParams(requestID: requestID)
            )
            runtime.model.replaceDomain(result.domain, cursor: nil)
            await runtime.syncHubMetadata(result.domain)
            return result.domain
        } catch CoveCallError.rpc(let rpcError) where rpcError.matches(.resultUnknown) {
            unknownRequest = UnknownRequestNotice(
                domainID: domainID,
                requestID: rpcError.unknownRequestID ?? requestID,
                operation: .backupRun,
                state: .unknown
            )
            return nil
        }
    }

    /// Revokes another paired client's credential on the hub (`_cove/client/revoke`).
    public func revokeClient(domainID: String, clientID: String) async throws {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        _ = try await runtime.client.call(
            CoveOps.clientRevoke,
            ClientRevokeParams(client: clientID)
        )
        runtime.model.removeClient(clientID: clientID)
    }

    /// Asks this paired client for a fresh one-time pairing code, link, and 10-minute expiry
    /// (`_cove/client/create_pairing`). The link is drawn as a QR code and shared.
    public func createPairing(domainID: String) async throws -> ClientCreatePairingResult {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        return try await runtime.client.call(
            CoveOps.clientCreatePairing,
            ClientCreatePairingParams(requestID: UUIDv7.generate())
        )
    }

    /// Registers a browsed folder or repository on a node via `_cove/repo/add` and refreshes worktrees.
    @discardableResult
    public func addRepository(domainID: String, deviceID: String, path: String, create: Bool = false) async throws
        -> CoveWorkspace
    {
        guard let runtime = runtimes[domainID] else {
            throw CoveCallError.notConnected
        }
        let workspace = try await SessionWorkspaceService.registerRepository(
            client: runtime.client,
            deviceID: deviceID,
            path: path,
            create: create
        )
        runtime.model.upsertWorkspace(workspace)
        runtime.startRefetch(for: TopicKey(topic: .worktrees))
        return workspace
    }
}

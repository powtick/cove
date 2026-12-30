import Foundation

extension AppCoordinator {
    /// Remembers the agent a new session started with: the new-session page's next default.
    public func rememberLastAgent(_ agent: String) async {
        applySavedPreferences(await configStore.update { $0.lastAgent = agent })
    }

    /// Updates and persists the local appearance preference (`system`, `light`, or `dark`).
    public func setAppearance(_ appearance: AppearancePreference) async {
        applySavedPreferences(await configStore.update { $0.appearance = appearance })
    }

    /// Loads the caller's notification switches on a domain (`_cove/client/notify_prefs`).
    @discardableResult
    public func loadNotifyPrefs(domainID: String) async throws -> NotifyPrefs {
        guard let client = client(for: domainID) else {
            throw CoveCallError.notConnected
        }
        let result = try await client.call(CoveOps.clientNotifyPrefs, Empty())
        notifyPrefsByDomain[domainID] = result.prefs
        return result.prefs
    }

    /// Updates notification switches on a domain (`_cove/client/set_notify_prefs`), rolling back on error.
    @discardableResult
    public func updateNotifyPrefs(domainID: String, prefs: NotifyPrefs) async throws -> NotifyPrefs {
        guard let client = client(for: domainID) else {
            throw CoveCallError.notConnected
        }
        let previous = notifyPrefsByDomain[domainID]
        notifyPrefsByDomain[domainID] = prefs
        do {
            let result = try await client.call(
                CoveOps.clientSetNotifyPrefs,
                ClientSetNotifyPrefsParams(prefs: prefs)
            )
            notifyPrefsByDomain[domainID] = result.prefs
            return result.prefs
        } catch {
            if let previous {
                notifyPrefsByDomain[domainID] = previous
            } else {
                notifyPrefsByDomain.removeValue(forKey: domainID)
            }
            throw error
        }
    }

    /// Leaves a domain on this client only: attempts `POST /auth/logout` if reachable, disconnects,
    /// deletes local Keychain credentials, SQLite cache, drafts, and domain record without affecting
    /// the hub or other paired clients.
    ///
    /// Returns `true` when remote `POST /auth/logout` succeeded; local cleanup always runs.
    @discardableResult
    public func leaveDomain(domainID: String) async -> Bool {
        var revokedRemotely = false
        let storedRecord = (try? await domainStore.domain(id: domainID)) ?? appStore.domain(id: domainID)?.record
        let storedCredential = try? await domainStore.credential(for: domainID)

        if let httpTransport, let record = storedRecord, let credential = storedCredential {
            let authClient = HubAuthClient(transport: httpTransport)
            let open = await runtimes[domainID]?.client.currentAddress
            if (try? await authClient.logout(domain: record, credential: credential, at: open)) != nil {
                revokedRemotely = true
            }
        }

        await discardDomain(id: domainID) { [domainStore] in
            try? await domainStore.leaveDomain(domainID: domainID)
        }
        return revokedRemotely
    }

    /// Reads `GET /auth/info` on a joined domain to discover `latest_client.ios` and compatibility.
    /// No-op when this build has no update channel (`distribution != .testflight`).
    public func refreshAppUpdate(for domainID: String) async {
        guard appUpdate.canOpenTestFlight,
            let httpTransport,
            let record = appStore.domain(id: domainID)?.record
        else {
            return
        }
        let authClient = HubAuthClient(transport: httpTransport)
        do {
            let open = await runtimes[domainID]?.client.currentAddress
            let info = try await authClient.fetchInfo(for: record, at: open)
            guard let domain = appStore.domain(id: domainID) else { return }
            let outdatedByInfo: Bool
            if case .clientOutdated = HubAuthClient.evaluateCompatibility(
                address: record.preferredAddress ?? record.addresses.first ?? "",
                info: info,
                clientVersion: clientVersion
            ) {
                outdatedByInfo = true
            } else {
                outdatedByInfo = false
            }
            let outdatedByState: Bool
            if case .clientOutdated = domain.connectionState {
                outdatedByState = true
            } else {
                outdatedByState = false
            }
            appUpdate.observe(
                domainID: domainID,
                latestIOSVersion: info.latestClient?.ios?.version,
                outdated: outdatedByInfo || outdatedByState
            )
        } catch {
            // View cancellation (e.g. leaving Settings → About while refreshing) is not a hub failure;
            // keep any previously discovered offer intact.
            guard !Task.isCancelled, !(error is CancellationError) else { return }
            guard let domain = appStore.domain(id: domainID) else { return }
            let outdatedByState: Bool
            if case .clientOutdated = domain.connectionState {
                outdatedByState = true
            } else {
                outdatedByState = false
            }
            appUpdate.observe(domainID: domainID, latestIOSVersion: nil, outdated: outdatedByState)
        }
    }

    /// Refreshes client update discovery across every joined domain (called when Settings → About opens).
    public func checkForAppUpdates() async {
        guard appUpdate.canOpenTestFlight else { return }
        let ids = appStore.domains.map(\.id)
        await withTaskGroup(of: Void.self) { group in
            for id in ids {
                group.addTask { await self.refreshAppUpdate(for: id) }
            }
        }
    }

    /// The domain filter: every page lists only this domain, or all of them (nil). Kept on this device; an unfinished
    /// new session stays where it was.
    public func setDomainFilter(_ domainID: String?) {
        guard appStore.chosenScope != domainID else { return }
        appStore.setScope(domainID)
        Task {
            // Whichever write runs last keeps the latest choice.
            let chosen = appStore.chosenScope
            applySavedPreferences(await configStore.update { $0.domainFilter = chosen })
        }
    }
}

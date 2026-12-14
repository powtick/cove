import Foundation

extension AppCoordinator {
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
            if (try? await authClient.logout(domain: record, credential: credential)) != nil {
                revokedRemotely = true
            }
        }

        await discardDomain(id: domainID) { [domainStore] in
            try? await domainStore.leaveDomain(domainID: domainID)
        }
        return revokedRemotely
    }
}

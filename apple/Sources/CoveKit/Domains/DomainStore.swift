import Foundation

/// Coordinates persisted domains, their credentials, local cache, drafts, and lifecycle cleanup rules.
///
/// Implements the cleanup semantics in `docs/architecture/api.md` §4.3, `docs/architecture/boundary.md`,
/// and `design/modules.md` §5:
/// - `credential_revoked` removes the credential, domain record, local cache, and per-domain drafts;
///   the only way back is a new pairing code.
/// - Explicit local leave (`leaveDomain`) performs the same local removal after the caller has
///   revoked the credential on the hub.
public actor DomainStore {
    private let credentials: any CredentialStore
    private let cache: (any DomainCacheStore)?
    private let configStore: LocalConfigStore

    public init(
        credentials: any CredentialStore,
        cache: (any DomainCacheStore)? = nil,
        configStore: LocalConfigStore
    ) {
        self.credentials = credentials
        self.cache = cache
        self.configStore = configStore
    }

    /// Returns all paired domains in saved order.
    public func domains() async throws -> [DomainRecord] {
        try await credentials.loadDomains()
    }

    /// Looks up a single domain by `hub_id`.
    public func domain(id: String) async throws -> DomainRecord? {
        try await credentials.loadDomains().first { $0.id == id }
    }

    /// Returns the stored credential for a domain, if paired.
    public func credential(for domainID: String) async throws -> DomainCredential? {
        try await credentials.loadCredential(domainID: domainID)
    }

    func pushKey(domainID: String, inserting key: Data? = nil) async throws -> Data? {
        try await credentials.pushKey(domainID: domainID, inserting: key)
    }

    /// Saves or updates a domain record and optionally stores a new bearer credential.
    public func upsert(_ domain: DomainRecord, credential: DomainCredential? = nil) async throws {
        try await credentials.saveDomain(domain)
        if let credential {
            try await credentials.saveCredential(credential, domainID: domain.id)
        }
    }

    /// Updates a domain's display name and address list (for example after a `domain` topic update).
    @discardableResult
    public func updateHubMetadata(
        domainID: String, name: String? = nil, addresses: [String]? = nil, relayAddr: String? = nil
    ) async throws
        -> DomainRecord?
    {
        guard var record = try await domain(id: domainID) else { return nil }
        if let name, !name.isEmpty {
            record.name = name
        }
        if let addresses { record.replaceAddresses(addresses, relayAddr: relayAddr) }
        try await credentials.saveDomain(record)
        return record
    }

    func remember(_ address: String, domainID: String, fingerprint: Fingerprint) async throws {
        guard var record = try await domain(id: domainID), record.fingerprint == fingerprint else { return }
        let previous = record.preferredAddress
        record.remember(address)
        if previous != record.preferredAddress { try await credentials.saveDomain(record) }
    }

    /// Records this client's identity learned from `_cove/hello`.
    @discardableResult
    public func updateClientIdentity(
        domainID: String,
        clientID: String,
        deviceID: String
    ) async throws -> DomainRecord? {
        guard var record = try await domain(id: domainID) else { return nil }
        record.clientID = clientID
        record.deviceID = deviceID
        try await credentials.saveDomain(record)
        return record
    }

    /// Removes the credential, domain record, local cache, and per-domain drafts after the hub
    /// revoked this client's pairing. The domain is gone from this device until paired again.
    public func applyCredentialRevoked(domainID: String) async throws {
        try await credentials.removeCredential(domainID: domainID)
        try await credentials.removeDomain(id: domainID)
        try await clearCacheForDomain(domainID: domainID)
        await configStore.clearDrafts(domainID: domainID)
    }

    /// Completely removes a domain, its credential, local cache, and per-domain drafts (explicit local leave).
    public func leaveDomain(domainID: String) async throws {
        try await applyCredentialRevoked(domainID: domainID)
    }

    private func clearCacheForDomain(domainID: String) async throws {
        guard let cache else { return }
        try await cache.clear(hubID: domainID)
    }
}

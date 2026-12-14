import Foundation

#if canImport(Security)
    import Security
#endif

/// Errors thrown while persisting or loading domains and credentials.
public enum CredentialStoreError: Error, Hashable, Sendable {
    case notPaired
    case pushKeyMissing
    case encodingFailed
    case decodingFailed
    case storageFailed(status: Int32)
}

/// Persistent storage for paired domains and their client bearer credentials (device-only).
public protocol CredentialStore: Sendable {
    func loadDomains() async throws -> [DomainRecord]
    func saveDomain(_ domain: DomainRecord) async throws
    func removeDomain(id: String) async throws
    func loadCredential(domainID: String) async throws -> DomainCredential?
    func saveCredential(_ credential: DomainCredential, domainID: String) async throws
    func removeCredential(domainID: String) async throws
    /// Read, or atomically insert when this domain is still paired. Never regenerate a key on a tap.
    func pushKey(domainID: String, inserting proposed: Data?) async throws -> Data?
}

/// In-memory credential store for unit tests and non-Keychain environments.
public actor InMemoryCredentialStore: CredentialStore {
    private var orderedIDs: [String] = []
    private var domains: [String: DomainRecord] = [:]
    private var credentials: [String: DomainCredential] = [:]
    private var pushKeys: [String: Data] = [:]

    public init(domains: [DomainRecord] = [], credentials: [String: DomainCredential] = [:]) {
        for domain in domains {
            orderedIDs.append(domain.id)
            self.domains[domain.id] = domain
        }
        self.credentials = credentials
    }

    public func loadDomains() -> [DomainRecord] {
        orderedIDs.compactMap { domains[$0] }
    }

    public func saveDomain(_ domain: DomainRecord) {
        if domains[domain.id] == nil {
            orderedIDs.append(domain.id)
        }
        domains[domain.id] = domain
    }

    public func removeDomain(id: String) {
        domains[id] = nil
        orderedIDs.removeAll { $0 == id }
    }

    public func loadCredential(domainID: String) -> DomainCredential? {
        credentials[domainID]
    }

    public func saveCredential(_ credential: DomainCredential, domainID: String) {
        credentials[domainID] = credential
    }

    public func pushKey(domainID: String, inserting proposed: Data?) -> Data? {
        guard credentials[domainID] != nil else { return nil }
        if pushKeys[domainID] == nil { pushKeys[domainID] = proposed }
        return pushKeys[domainID]
    }

    public func removeCredential(domainID: String) {
        pushKeys[domainID] = nil
        credentials[domainID] = nil
    }
}

#if canImport(Security)
    /// Apple Keychain-backed credential store using device-only protection.
    ///
    /// Domains and tokens are stored as `kSecClassGenericPassword` items with
    /// `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` so they never sync via iCloud Keychain
    /// and remain readable during background APNs handling.
    public actor KeychainCredentialStore: CredentialStore {
        private let service: String
        private let domainsAccount = "cove.domains.index"
        private let credentialPrefix = "cove.credential."
        private static let pushPrefix = "cove.push."

        public init(service: String = "dev.powtick.cove.credentials") {
            self.service = service
        }

        public func loadDomains() throws -> [DomainRecord] {
            guard let data = try readItem(account: domainsAccount) else {
                return []
            }
            do {
                return try JSONDecoder().decode([DomainRecord].self, from: data)
            } catch {
                throw CredentialStoreError.decodingFailed
            }
        }

        public func saveDomain(_ domain: DomainRecord) throws {
            var current = try loadDomains()
            if let index = current.firstIndex(where: { $0.id == domain.id }) {
                current[index] = domain
            } else {
                current.append(domain)
            }
            try writeDomains(current)
        }

        public func removeDomain(id: String) throws {
            var current = try loadDomains()
            current.removeAll { $0.id == id }
            try writeDomains(current)
        }

        public func loadCredential(domainID: String) throws -> DomainCredential? {
            guard let data = try readItem(account: credentialPrefix + domainID) else {
                return nil
            }
            do {
                return try JSONDecoder().decode(DomainCredential.self, from: data)
            } catch {
                throw CredentialStoreError.decodingFailed
            }
        }

        public func saveCredential(_ credential: DomainCredential, domainID: String) throws {
            let data: Data
            do {
                data = try JSONEncoder().encode(credential)
            } catch {
                throw CredentialStoreError.encodingFailed
            }
            try upsertItem(account: credentialPrefix + domainID, data: data)
        }

        public func pushKey(domainID: String, inserting proposed: Data?) throws -> Data? {
            guard let owner = try item(account: credentialPrefix + domainID)?.group else { return nil }
            let account = Self.pushPrefix + domainID
            // Use the signed app identifier, including its actual prefix, even on upgrades.
            let shared = owner + ".push"
            if let key = try item(account: account) {
                if key.group == owner {
                    // Move the item atomically. Failure leaves the registered private key intact.
                    let query = baseQuery(account: account, group: owner)
                    let status = SecItemUpdate(query as CFDictionary, [kSecAttrAccessGroup: shared] as CFDictionary)
                    guard status == errSecSuccess else { throw CredentialStoreError.storageFailed(status: status) }
                }
                return key.data
            }
            if let proposed { try upsertItem(account: account, data: proposed, group: shared) }
            return proposed
        }

        /// The extension can see only the push group. It never reads a bearer or creates a key.
        nonisolated func notificationKey(domainID: String) throws -> Data? {
            try readItem(account: Self.pushPrefix + domainID)
        }

        public func removeCredential(domainID: String) throws {
            try deleteItem(account: Self.pushPrefix + domainID)
            try deleteItem(account: credentialPrefix + domainID)
        }

        private func writeDomains(_ domains: [DomainRecord]) throws {
            let data: Data
            do {
                data = try JSONEncoder().encode(domains)
            } catch {
                throw CredentialStoreError.encodingFailed
            }
            try upsertItem(account: domainsAccount, data: data)
        }

        private nonisolated func baseQuery(account: String, group: String? = nil) -> [String: Any] {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
            ]
            if let group {
                query[kSecAttrAccessGroup as String] = group
            }
            return query
        }

        private nonisolated func readItem(account: String) throws -> Data? {
            try item(account: account)?.data
        }

        private nonisolated func item(account: String) throws -> (data: Data, group: String)? {
            var query = baseQuery(account: account)
            query[kSecReturnData as String] = true
            query[kSecReturnAttributes as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            if status == errSecItemNotFound {
                return nil
            }
            guard status == errSecSuccess, let result = item as? [String: Any],
                let data = result[kSecValueData as String] as? Data,
                let group = result[kSecAttrAccessGroup as String] as? String
            else {
                throw CredentialStoreError.storageFailed(status: status)
            }
            return (data, group)
        }

        private func upsertItem(account: String, data: Data, group: String? = nil) throws {
            let query = baseQuery(account: account, group: group)
            let attributes: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
            if updateStatus == errSecSuccess {
                return
            }
            guard updateStatus == errSecItemNotFound else {
                throw CredentialStoreError.storageFailed(status: updateStatus)
            }
            var addQuery = query
            for (key, value) in attributes {
                addQuery[key] = value
            }
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw CredentialStoreError.storageFailed(status: addStatus)
            }
        }

        private func deleteItem(account: String) throws {
            let status = SecItemDelete(baseQuery(account: account) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                throw CredentialStoreError.storageFailed(status: status)
            }
        }
    }
#endif

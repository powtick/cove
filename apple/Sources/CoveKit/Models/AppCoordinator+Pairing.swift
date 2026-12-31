import Foundation

extension AppCoordinator {
    /// Why pairing a new domain failed, mapped from `GET /auth/info` and `POST /auth/pair` (`design/modules.md` §5).
    public enum PairingFailure: Error, Hashable, Sendable {
        /// Not a `cove://connect?...` link, or missing the one-time code.
        case invalidLink
        /// The link was made by a newer hub version; this app needs an update first.
        case newerLink
        /// None of the link's addresses answered.
        case unreachable
        /// The pinned certificate or hub id does not match the link.
        case notThisDomain
        /// The hub has not finished `cove hub setup`.
        case setupIncomplete
        /// The one-time code expired or was already used.
        case codeInvalid
        /// Too many attempts from this address; wait `retryAfterS` seconds (or show a default countdown).
        case rateLimited(retryAfterS: Int?)
        /// This app is older than the hub's `min_client.ios`.
        case clientOutdated(minVersion: String)
        /// The hub's `_cove` API has no version in common with this app.
        case hubOutdated
        /// The paired credential could not be written to the Keychain.
        case credentialStorage
    }

    /// Outcome of pairing a connect link.
    public enum PairDomainOutcome: Hashable, Sendable {
        /// Pairing succeeded; the domain is attached and selected.
        case joined(domainID: String)
        /// This device already has the domain; it was selected instead of pairing again.
        case alreadyJoined(domainID: String)
    }

    /// Parses a `cove://connect` link, probes the hub, exchanges the one-time code for this
    /// client's credential, and attaches the domain. Credentials live in the Keychain.
    ///
    /// Never represents a failed Keychain write as a join.
    public func pairDomain(connectLink rawLink: String) async throws -> PairDomainOutcome {
        let target: ConnectTarget
        switch ConnectLink.parse(rawLink) {
        case .valid(let parsed):
            target = parsed
        case .newer:
            throw PairingFailure.newerLink
        case .invalid:
            throw PairingFailure.invalidLink
        }
        guard let code = target.code?.trimmingCharacters(in: .whitespacesAndNewlines),
            !code.isEmpty,
            let fingerprint = Fingerprint(strictBase64: target.fingerprint)
        else {
            throw PairingFailure.invalidLink
        }
        let existing = appStore.domain(id: target.hubID)
        // A domain whose saved credential could not be read is paired again, replacing that credential.
        if let existing, !existing.credentialUnreadable {
            await selectDomain(target.hubID)
            return .alreadyJoined(domainID: target.hubID)
        }
        guard let httpTransport else { throw PairingFailure.unreachable }
        let authClient = HubAuthClient(transport: httpTransport)

        let info: AuthInfo
        let address: String
        let preferred = existing?.record.fingerprint == fingerprint ? existing?.record.preferredAddress : nil
        do {
            switch try await authClient.probe(target: target, clientVersion: clientVersion, preferred: preferred) {
            case .compatible(let winner, let probeInfo):
                info = probeInfo
                address = winner
            case .clientOutdated(let minVersion, _):
                throw PairingFailure.clientOutdated(minVersion: minVersion)
            case .hubOutdated:
                throw PairingFailure.hubOutdated
            case .setupIncomplete:
                throw PairingFailure.setupIncomplete
            case .hubIDMismatch:
                throw PairingFailure.notThisDomain
            }
        } catch let failure as PairingFailure {
            throw failure
        } catch let error as HubAuthError {
            throw Self.pairingFailure(from: error)
        }

        var who = clientInfo
        if let clientID = existing?.record.clientID { who.clientID = clientID }
        let response: PostAuthPairResponse
        do {
            response = try await authClient.pair(
                address: address, fingerprint: fingerprint,
                request: PostAuthPairRequest(code: code, client: who)
            )
        } catch let error as HubAuthError {
            throw Self.pairingFailure(from: error)
        }

        let domainName = info.domainName.trimmingCharacters(in: .whitespacesAndNewlines)
        var record = DomainRecord(
            id: target.hubID,
            name: domainName.isEmpty ? target.hubID : domainName,
            addresses: target.addrs,
            relayAddr: target.relayAddr,
            fingerprint: fingerprint,
            clientID: response.clientID,
            deviceID: response.deviceID
        )
        record.remember(address)
        let credential = DomainCredential(token: response.credential)
        do {
            try await domainStore.upsert(record, credential: credential)
        } catch {
            throw PairingFailure.credentialStorage
        }
        // The page that asked may go once the domain is in the list, and its task is cancelled with it: this part runs in
        // a task of its own, or the domain would stay in the list without ever connecting.
        await Task {
            guard let existing else {
                await attachDomain(record, credential: credential)
                // The filter would hide the domain just joined.
                return setDomainFilter(nil)
            }
            // Pairing again on a domain already in the list: swap in the new credential and connect with it.
            existing.record = record
            existing.credentialUnreadable = false
            guard let client = runtimes[record.id]?.client else {
                return await attachDomain(record, credential: credential)
            }
            await client.updateDomain(record)
            await client.updateCredential(credential)
            await client.start()
        }.value
        appUpdate.observe(
            domainID: record.id,
            latestIOSVersion: info.latestClient?.ios?.version,
            outdated: false
        )
        await selectDomain(record.id)
        return .joined(domainID: record.id)
    }

    /// Maps an HTTP-level auth failure onto the user-facing pairing failure table.
    private static func pairingFailure(from error: HubAuthError) -> PairingFailure {
        switch error {
        case .fingerprintMismatch:
            return .notThisDomain
        case .invalidFingerprint:
            return .invalidLink
        case .noAddresses:
            return .invalidLink
        case .decodingFailed:
            return .unreachable
        case .unreachable:
            return .unreachable
        case .api(let rpcError):
            switch rpcError.name {
            case CoveErrorName.codeInvalid.rawValue, CoveErrorName.codeExpired.rawValue:
                return .codeInvalid
            case CoveErrorName.setupNotDone.rawValue:
                return .setupIncomplete
            case CoveErrorName.rateLimited.rawValue:
                return .rateLimited(retryAfterS: rpcError.retryAfterSeconds)
            case CoveErrorName.clientOutdated.rawValue:
                return .clientOutdated(minVersion: rpcError.minClientVersion ?? "")
            case CoveErrorName.unsupportedVersion.rawValue:
                return .hubOutdated
            default:
                return .unreachable
            }
        }
    }
}

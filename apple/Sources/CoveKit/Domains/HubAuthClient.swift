import Foundation

/// Outcome of probing a hub's `GET /auth/info` before pairing (`design/modules.md` §5, `api.md` §2).
public enum HubProbeResult: Hashable, Sendable {
    /// Hub matches the link's `hub_id`, is version-compatible, and finished setup; ready to pair.
    case compatible(address: String, info: AuthInfo)
    /// Client app version is older than `info.minClient.ios` or older than `info.api.min`.
    case clientOutdated(minVersion: String, info: AuthInfo)
    /// Hub API max version is older than what this client supports.
    case hubOutdated(info: AuthInfo)
    /// Hub has not finished `cove hub setup`.
    case setupIncomplete(info: AuthInfo)
    /// Reached a hub whose `hub_id` does not match the scanned link ("not this domain").
    case hubIDMismatch(expected: String, actual: String)
}

/// Failure thrown by ``HubAuthClient`` HTTP calls.
public enum HubAuthError: Error, Hashable, Sendable {
    case invalidFingerprint
    case noAddresses
    case fingerprintMismatch
    case unreachable(String)
    case decodingFailed(String)
    case api(CoveRPCError)
}

/// Typed pinned-HTTPS client for hub `/auth/*` endpoints (`docs/architecture/api.md` §2 & §5.1).
///
/// Probing never persists domain records or credentials; callers store the domain only after
/// pairing succeeds.
public struct HubAuthClient: Sendable {
    private let transport: any HTTPTransport
    private let sleepMs: DomainClient.SleepFunction
    private let supportedAPIVersions: [Int]

    public init(
        transport: any HTTPTransport,
        supportedAPIVersions: [Int] = CoveKit.supportedCoveAPIVersions,
        sleepMs: @escaping DomainClient.SleepFunction = { try await Task.sleep(for: .milliseconds($0)) }
    ) {
        self.sleepMs = sleepMs
        self.transport = transport
        self.supportedAPIVersions = supportedAPIVersions
    }

    /// Only credential-free probes race. Every reply must match both the pin and the scanned hub.
    public func probe(target: ConnectTarget, clientVersion: String, preferred: String? = nil) async throws
        -> HubProbeResult
    {
        guard let fingerprint = Fingerprint(parsing: target.fingerprint) else { throw HubAuthError.invalidFingerprint }
        let addresses = HubAddress.ordered(target.addrs, preferred: target.relayAddr == preferred ? nil : preferred)
        return try await firstRoute(
            addresses, relayAddr: target.relayAddr, hubID: target.hubID, fingerprint: fingerprint,
            clientVersion: clientVersion)
    }

    func route(for domain: DomainRecord) async throws -> String {
        let addresses = domain.dialAddresses
        guard let first = addresses.first else { throw HubAuthError.noAddresses }
        guard addresses.count > 1 else { return first }
        let result = try await firstRoute(
            addresses, relayAddr: domain.relayAddr, hubID: domain.id, fingerprint: domain.fingerprint,
            clientVersion: nil)
        guard case .compatible(let address, _) = result else { throw HubAuthError.unreachable(HubAddress.wrongHub) }
        return address
    }

    /// Fetches `GET /auth/info` over a pinned route whose `hub_id` matches `domain.id`: `address`, where the open
    /// connection runs, or else the first of all to answer.
    public func fetchInfo(for domain: DomainRecord, at address: String? = nil) async throws -> AuthInfo {
        let addresses = address.map { [$0] } ?? domain.dialAddresses
        guard !addresses.isEmpty else { throw HubAuthError.noAddresses }
        let result = try await firstRoute(
            addresses, relayAddr: domain.relayAddr, hubID: domain.id, fingerprint: domain.fingerprint,
            clientVersion: nil)
        guard case .compatible(_, let info) = result else { throw HubAuthError.unreachable(HubAddress.wrongHub) }
        return info
    }

    private enum Attempt: Sendable {
        case result(HubProbeResult)
        case failed(HubAuthError)

        var priority: Int {
            switch self {
            case .result(.clientOutdated), .result(.hubOutdated), .result(.setupIncomplete), .result(.compatible): 4
            case .failed(.fingerprintMismatch): 3
            case .result(.hubIDMismatch): 2
            case .failed(.api), .failed(.decodingFailed): 1
            default: 0
            }
        }
    }

    private func firstRoute(
        _ addresses: [String], relayAddr: String?, hubID: String, fingerprint: Fingerprint, clientVersion: String?,
        health: Bool = false
    )
        async throws -> HubProbeResult
    {
        guard !addresses.isEmpty else { throw HubAuthError.noAddresses }
        try Task.checkCancellation()
        // AsyncStream lets the winner return even if a losing transport is slow to acknowledge cancellation.
        let (results, continuation) = AsyncStream.makeStream(of: (Int, Attempt).self)
        var remaining = addresses.filter { $0 != relayAddr }.count
        let delay = relayDelay(remaining > 0 && remaining < addresses.count, sleep: sleepMs)
        let jobs = addresses.enumerated().map { index, address in
            Task {
                if address == relayAddr { await delay?.value }
                guard !Task.isCancelled else { return }
                let attempt: Attempt
                do {
                    if health {
                        let body = try await send(
                            .init(method: "GET", path: SharedConstants.healthPath), address: address,
                            fingerprint: fingerprint)
                        guard
                            try JSONDecoder().decode([String: String].self, from: body)["status"]
                                == SharedConstants.healthStatus
                        else { throw HubAuthError.unreachable("health") }
                        try Task.checkCancellation()
                    }
                    let info = try await info(at: address, fingerprint: fingerprint)
                    if info.hubID != hubID {
                        attempt = .result(.hubIDMismatch(expected: hubID, actual: info.hubID))
                    } else if let clientVersion {
                        attempt = .result(
                            Self.evaluateCompatibility(
                                address: address, info: info,
                                clientVersion: clientVersion, supportedAPIVersions: supportedAPIVersions))
                    } else {
                        attempt = .result(.compatible(address: address, info: info))
                    }
                } catch let error as HubAuthError {
                    attempt = .failed(error)
                } catch { attempt = .failed(.unreachable(String(describing: error))) }
                continuation.yield((index, attempt))
            }
        }
        defer {
            continuation.finish()
            for job in jobs { job.cancel() }
            delay?.cancel()
        }
        var rejected: [(Int, Attempt)] = []
        for await (index, attempt) in results {
            try Task.checkCancellation()
            if case .result(let result) = attempt, case .compatible = result { return result }
            if addresses[index] != relayAddr { remaining -= 1 }
            if remaining == 0 { delay?.cancel() }
            rejected.append((index, attempt))
            if rejected.count == jobs.count { break }
        }
        try Task.checkCancellation()
        let best = rejected.max { ($0.1.priority, -$0.0) < ($1.1.priority, -$1.0) }
        switch best?.1 {
        case .result(let result): return result
        case .failed(let error): throw error
        case nil: throw HubAuthError.noAddresses
        }
    }

    func directAvailable(_ domain: DomainRecord) async -> Bool {
        let addresses = domain.dialAddresses.filter { $0 != domain.relayAddr }
        let result = try? await firstRoute(
            addresses, relayAddr: nil, hubID: domain.id, fingerprint: domain.fingerprint, clientVersion: nil,
            health: true)
        if case .compatible = result { return true }
        return false
    }

    func info(at address: String, fingerprint: Fingerprint) async throws -> AuthInfo {
        let body = try await send(.init(method: "GET", path: "/auth/info"), address: address, fingerprint: fingerprint)
        return try decode(body)
    }

    /// Evaluates API range, `min_client.ios`, and `setup_done` for a fetched ``AuthInfo``.
    public static func evaluateCompatibility(
        address: String,
        info: AuthInfo,
        clientVersion: String,
        supportedAPIVersions: [Int] = CoveKit.supportedCoveAPIVersions
    ) -> HubProbeResult {
        let minClient = info.minClient.ios
        if !minClient.isEmpty, compareSemver(clientVersion, minClient) < 0 {
            return .clientOutdated(minVersion: minClient, info: info)
        }
        let hasCommonAPI = supportedAPIVersions.contains { $0 >= info.api.min && $0 <= info.api.max }
        if !hasCommonAPI {
            let maxClient = supportedAPIVersions.max() ?? 1
            if info.api.max < maxClient {
                return .hubOutdated(info: info)
            }
            return .clientOutdated(minVersion: minClient, info: info)
        }
        if !info.setupDone {
            return .setupIncomplete(info: info)
        }
        return .compatible(address: address, info: info)
    }

    /// Exchanges a one-time pairing code for this client's long-lived credential via `POST /auth/pair`.
    func pair(address: String, fingerprint: Fingerprint, request payload: PostAuthPairRequest) async throws
        -> PostAuthPairResponse
    {
        let request = HTTPRequest(
            method: "POST", path: "/auth/pair", headers: ["Content-Type": "application/json"],
            body: try JSONEncoder().encode(payload))
        let body = try await send(request, address: address, fingerprint: fingerprint)
        return try decode(body)
    }

    /// Revokes this client's credential once, even when the selected route loses the response. `open`: where the
    /// domain's connection runs, when there is one.
    public func logout(domain: DomainRecord, credential: DomainCredential, at open: String? = nil) async throws {
        let address: String
        if let open { address = open } else { address = try await route(for: domain) }
        let request = HTTPRequest(method: "POST", path: "/auth/logout", bearerToken: credential.token)
        _ = try await send(request, address: address, fingerprint: domain.fingerprint)
    }

    private func send(_ request: HTTPRequest, address: String, fingerprint: Fingerprint) async throws -> Data {
        try Task.checkCancellation()
        let response: HTTPResponse
        do {
            response = try await transport.send(request, address: address, pinnedFingerprint: fingerprint)
        } catch ConnectionFailure.fingerprintMismatch {
            throw HubAuthError.fingerprintMismatch
        } catch { throw HubAuthError.unreachable(String(describing: error)) }
        guard (200..<300).contains(response.statusCode) else {
            throw HubAuthError.api(CoveRPCError.fromHTTPBody(response.body, statusCode: response.statusCode))
        }
        return response.body
    }

    private func decode<Value: Decodable>(_ body: Data) throws -> Value {
        do { return try JSONDecoder().decode(Value.self, from: body) } catch {
            throw HubAuthError.decodingFailed(String(describing: error))
        }
    }

    /// Compares semantic versions matching `backend/src/shared/version.ts`:
    /// numeric core segments first, then pre-release `<` release; `+build` metadata is ignored.
    static func compareSemver(_ lhs: String, _ rhs: String) -> Int {
        let left = parseSemver(lhs)
        let right = parseSemver(rhs)
        let count = max(left.core.count, right.core.count)
        for index in 0..<count {
            let l = index < left.core.count ? left.core[index] : 0
            let r = index < right.core.count ? right.core[index] : 0
            if l != r {
                return l < r ? -1 : 1
            }
        }
        if left.prerelease == right.prerelease { return 0 }
        guard let leftPre = left.prerelease else { return 1 }
        guard let rightPre = right.prerelease else { return -1 }
        return leftPre < rightPre ? -1 : 1
    }

    private static func parseSemver(_ version: String) -> (core: [Int], prerelease: String?) {
        let withoutBuild = version.split(separator: "+", maxSplits: 1).first.map(String.init) ?? version
        if let dash = withoutBuild.firstIndex(of: "-") {
            let coreText = String(withoutBuild[..<dash])
            let pre = String(withoutBuild[withoutBuild.index(after: dash)...])
            return (coreText.split(separator: ".").map { Int($0) ?? 0 }, pre)
        }
        return (withoutBuild.split(separator: ".").map { Int($0) ?? 0 }, nil)
    }
}

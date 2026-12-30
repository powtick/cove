import AgentBridgeKit
import Foundation

/// Events emitted by ``DomainClient`` to observers (UI stores, cache writers, auth coordinators).
public enum DomainClientEvent: Sendable {
    case stateChanged(DomainConnectionState)
    case connected(HelloResult)
    case preferredAddress(String, fingerprint: Fingerprint)
    case topicWatchAcknowledged(acks: [WatchResult.Subscription], resets: [TopicKey])
    case topicChanged(ChangedParams)
    case topicNeedsReset(TopicKey)
    case closing(ClosingReason, disposition: ClosingDisposition)
    case fsChanged(FsChangedParams)
    case agentLoginHinted(AgentLoginHintedParams)
    case hostChanged(HostInfo)
    case abpEvent(ClientOutput)
    case extensionNotification(method: String, params: JSONValue?)
}

/// Result of probing `GET /abp` without `Upgrade` after a WebSocket HTTP 401 (`docs/architecture/api.md` §5.1).
enum AbpUnauthorizedProbeOutcome: Equatable, Sendable {
    case rejected
    case credentialValid
    case fingerprintMismatch
    case network(String)
}

/// Performs the plain `GET /abp` 401 probe (`docs/architecture/api.md` §5.1).
enum AbpAuthProbe {
    /// Sends a pinned HTTPS `GET /abp` without `Upgrade` headers using the same bearer token.
    ///
    /// Per `docs/architecture/api.md` §5.1, `/abp` authenticates before checking `Upgrade`:
    /// - `401` returns `{ error: { name, retryable } }` (`credential_revoked` or `invalid_credentials`);
    ///   either way this client's credential is dead and the domain must be paired again.
    /// - `426` (`Upgrade Required`) confirms the credential is valid and the client should reconnect.
    static func probe(
        httpTransport: any HTTPTransport,
        address: String,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async -> AbpUnauthorizedProbeOutcome {
        let request = HTTPRequest(method: "GET", path: "/abp", bearerToken: bearerToken)
        do {
            let response = try await httpTransport.send(
                request,
                address: address,
                pinnedFingerprint: pinnedFingerprint
            )
            if response.statusCode == 426 {
                return .credentialValid
            }
            if response.statusCode == 401 {
                return .rejected
            }
            // Non-401/426 responses (e.g. 503 during hub restart) are transient; retry with backoff
            // instead of treating them as invalid credentials and deleting stored tokens.
            return .network("HTTP \(response.statusCode)")
        } catch ConnectionFailure.fingerprintMismatch {
            return .fingerprintMismatch
        } catch {
            return .network(String(describing: error))
        }
    }
}

/// Manages in-flight JSON-RPC call continuations and timeout tasks owned by ``DomainClient``.
struct PendingCallTable {
    private var continuations: [RequestID: CheckedContinuation<JSONValue, any Error>] = [:]
    private var timeoutTasks: [RequestID: Task<Void, Never>] = [:]

    var isEmpty: Bool { continuations.isEmpty }

    mutating func register(
        _ requestID: RequestID,
        continuation: CheckedContinuation<JSONValue, any Error>,
        timeoutTask: Task<Void, Never>?
    ) {
        continuations[requestID] = continuation
        if let timeoutTask {
            timeoutTasks[requestID] = timeoutTask
        }
    }

    mutating func resolve(_ requestID: RequestID, with result: JSONValue) {
        timeoutTasks.removeValue(forKey: requestID)?.cancel()
        continuations.removeValue(forKey: requestID)?.resume(returning: result)
    }

    mutating func fail(_ requestID: RequestID, with error: any Error) {
        timeoutTasks.removeValue(forKey: requestID)?.cancel()
        continuations.removeValue(forKey: requestID)?.resume(throwing: error)
    }

    mutating func failAll(with error: any Error) {
        for task in timeoutTasks.values {
            task.cancel()
        }
        timeoutTasks.removeAll()
        let pending = continuations.values
        continuations.removeAll()
        for continuation in pending {
            continuation.resume(throwing: error)
        }
    }
}

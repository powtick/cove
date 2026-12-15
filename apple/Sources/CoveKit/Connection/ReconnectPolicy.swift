import Foundation

/// Action the client must take after receiving `_cove/connection/closing`.
public enum ClosingDisposition: Hashable, Sendable {
    /// Remove the credential, domain record, local cache, and per-domain drafts (`credential_revoked`);
    /// pairing again is the only way back.
    case removeDomain
    /// Reconnect using normal exponential backoff (`hub_restarting`).
    case reconnect
}

/// Evaluates the required client disposition for a `_cove/connection/closing` reason (`docs/architecture/api.md` §4.3).
public func dispositionForClosing(_ reason: ClosingReason) -> ClosingDisposition {
    reason == .credentialRevoked ? .removeDomain : .reconnect
}

/// Failure encountered while establishing or maintaining a hub connection.
public enum ConnectionFailure: Error, Hashable, Sendable {
    case noAddresses
    case invalidAddress(String)
    case missingCredential
    case fingerprintMismatch
    case tlsFailed(String)
    case unauthorized
    case protocolFatal(String)
    case network(String)
    case serverClosing(ClosingReason)
    case clientOutdated(minVersion: String)
    case hubOutdated(supportedAPI: [Int])
    case cancelled
}

/// Lifecycle state of a single domain connection.
public enum DomainConnectionState: Hashable, Sendable {
    case disconnected
    case connecting(address: String, attempt: Int)
    case handshaking
    case connected
    case reconnecting(attempt: Int, delayMs: Int, lastFailure: ConnectionFailure?)
    /// The hub no longer accepts this client's credential; the domain is removed locally.
    case credentialRevoked
    case clientOutdated(minVersion: String)
    case hubOutdated(supportedAPI: [Int])
}

/// Deterministic exponential backoff policy for reconnect scheduling.
public struct BackoffPolicy: Hashable, Sendable {
    public let initialDelayMs: Int
    public let maxDelayMs: Int
    public let multiplier: Double

    public init(initialDelayMs: Int = 500, maxDelayMs: Int = 30_000, multiplier: Double = 2.0) {
        self.initialDelayMs = max(0, initialDelayMs)
        self.maxDelayMs = max(self.initialDelayMs, maxDelayMs)
        self.multiplier = max(1.0, multiplier)
    }

    /// Computes the delay in milliseconds for a 1-based retry attempt, applying optional jitter factor in `[0, 1]`.
    public func delayMs(attempt: Int, jitterFactor: Double = 0.0) -> Int {
        guard attempt > 0 else { return 0 }
        let clampedExponent = min(attempt - 1, 20)
        let scaled = Double(initialDelayMs) * pow(multiplier, Double(clampedExponent))
        let capped = min(Double(maxDelayMs), scaled)
        let clampedJitter = max(0.0, min(1.0, jitterFactor))
        let adjusted = capped * (1.0 - 0.2 * clampedJitter)
        return max(0, Int(adjusted.rounded()))
    }
}

/// Heartbeat interval and probe timeout policy for hub connection liveness.
///
/// The watchdog cadence and dead threshold mirror desktop's `PING_MS` (20 s) and `2 * PING_MS` (40 s)
/// in `desktop/src/main/connection.ts`.
public struct ConnectionLivenessPolicy: Hashable, Sendable {
    /// ABP method answered directly by the hub gateway (`backend/src/hub/gateway/gateway.ts`,
    /// `backend/src/ops/abp-policy.ts`).
    public static let pingMethod = "ping"
    /// Interval between watchdog checks and `ping` probes in milliseconds (20 s, matching desktop `PING_MS`).
    public static let defaultPingIntervalMs = 20_000
    /// Number of silent watchdog intervals before a connected socket is declared dead (matching desktop `2 * PING_MS`).
    public static let defaultDeadIntervalCount = 2
    /// Silence threshold in milliseconds before tearing down a connected socket (40 s, matching desktop `2 * PING_MS`).
    public static let defaultDeadAfterMs = defaultPingIntervalMs * defaultDeadIntervalCount
    /// Timeout in milliseconds for the foreground `ping` probe when the app becomes active (15 s).
    ///
    /// The largest session snapshots are ~4 MiB and take ~9 s over a ~3.8 Mbit/s relay, with the
    /// `ping` reply queued behind them on the hub; 15 s leaves headroom so returning to the
    /// foreground does not drop a healthy connection mid-transfer.
    public static let defaultForegroundProbeTimeoutMs = 15_000

    public let pingIntervalMs: Int
    public let deadAfterMs: Int
    public let foregroundProbeTimeoutMs: Int

    public init(
        pingIntervalMs: Int = defaultPingIntervalMs,
        deadAfterMs: Int? = nil,
        foregroundProbeTimeoutMs: Int = defaultForegroundProbeTimeoutMs
    ) {
        let interval = max(0, pingIntervalMs)
        self.pingIntervalMs = interval
        self.deadAfterMs = max(interval, deadAfterMs ?? (interval * Self.defaultDeadIntervalCount))
        self.foregroundProbeTimeoutMs = max(0, foregroundProbeTimeoutMs)
    }
}

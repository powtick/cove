import AgentBridgeKit
import Foundation

/// Globally unique session key across multiple domains (`hub_id` + ABP session id).
///
/// Two domains can never collide even if they contain identical session identifiers.
public struct ScopedSessionID: Hashable, Sendable, Codable {
    public let domainID: String
    public let sessionID: String

    public init(domainID: String, sessionID: String) {
        self.domainID = domainID
        self.sessionID = sessionID
    }

    /// Stable string key for local preference maps (drafts, scroll positions).
    public var storageKey: String {
        "\(domainID)::\(sessionID)"
    }
}

/// A session's status mark at the end of its row, never on its agent mark
/// (`design/usecases/session-status.json` & `design/components.md` §1).
public enum SessionDotState: Hashable, Sendable {
    /// Idle and already viewed (or archived): nothing at the row's end, a faded mark.
    case none
    /// Unread completed turn (`lastActivityAt > seenAt` while idle): solid green dot.
    case unread
    /// Agent is actively running a turn: the turning spinner.
    case running
    /// Agent is waiting on user input (question / permission / plan / form): solid amber dot.
    case waiting
    /// Session errored: solid red dot.
    case error
    /// Domain hub or device node is unreachable/offline: hollow outline dot.
    case offline

    /// Urgency rank where higher values are more urgent
    /// (`waiting > error > unread > running > idle/offline`, matching `design/usecases/session-status.json`).
    public var urgencyRank: Int {
        switch self {
        case .waiting:
            return 4
        case .error:
            return 3
        case .unread:
            return 2
        case .running:
            return 1
        case .offline, .none:
            return 0
        }
    }

    /// Zero-based priority rank matching `design/usecases/session-status.json`
    /// (`0 = waiting`, `1 = error`, `2 = done/unread`, `3 = working/running`, `4 = idle/offline`).
    public var priorityRank: Int {
        4 - urgencyRank
    }

    /// Whether a branch containing a session with this last-known state expands by default (`design/flows.md` §14).
    public var expandsBranchByDefault: Bool {
        switch self {
        case .waiting, .error, .running:
            return true
        case .unread, .none, .offline:
            return false
        }
    }
}

/// Pure status-dot derivation rules shared across clients (`design/usecases/session-status.json`).
public enum SessionStatusRules {
    /// Derives the status dot directly from a generated ``CoveSession``.
    public static func dotState(
        for session: CoveSession,
        domainReachable: Bool,
        deviceOnline: Bool
    ) -> SessionDotState {
        dotState(
            sessionState: session.summary.state,
            pendingInteractions: session.summary.pendingInteractions,
            lastActivityAt: session.summary.lastActivityAt.rawValue,
            seenAt: session.seenAt?.rawValue,
            domainReachable: domainReachable,
            deviceOnline: deviceOnline,
            archived: session.archivedAt != nil,
            background: session.background
        )
    }

    /// Ignore connectivity so going offline does not fold previously expanded branches.
    public static func lastKnownDotState(for session: CoveSession) -> SessionDotState {
        dotState(for: session, domainReachable: true, deviceOnline: true)
    }

    /// Derives the session row's corner dot state from ABP state, reachability, read timestamp, and archive status.
    public static func dotState(
        sessionState: SessionState,
        pendingInteractions: Int,
        lastActivityAt: String,
        seenAt: String?,
        domainReachable: Bool,
        deviceOnline: Bool,
        archived: Bool = false,
        background: CoveSession.Background? = nil
    ) -> SessionDotState {
        if archived {
            return .none
        }
        if !domainReachable || !deviceOnline {
            return .offline
        }
        if pendingInteractions > 0 || background?.status == .waiting || sessionState.startupBlocked == true
            || sessionState.activity.normalized == .waiting
        {
            return .waiting
        }
        if sessionState.error != nil {
            return .error
        }
        if sessionState.activity.normalized == .working || sessionState.presence.normalized == .starting
            || hasBackground(sessionState, background: background)
        {
            return .running
        }
        return isUnread(lastActivityAt: lastActivityAt, seenAt: seenAt) ? .unread : .none
    }

    private static func hasBackground(_ sessionState: SessionState, background: CoveSession.Background?) -> Bool {
        // The hub's count takes precedence over the locally available session state, even when zero.
        if let background { return background.count > 0 }
        return sessionState.subagents?.contains(where: { $0.depth == 1 && BackgroundEntry.active($0) }) == true
            || sessionState.background?.tasks?.contains(where: {
                $0.parent == nil && $0.kind != .subagent && BackgroundEntry.active($0)
            }) == true
            || (sessionState.background?.count ?? 0) > 0
    }

    /// Returns whether the latest content activity happened after this client last viewed the session.
    public static func isUnread(lastActivityAt: String, seenAt: String?) -> Bool {
        guard !lastActivityAt.isEmpty else { return false }
        guard let seenAt, !seenAt.isEmpty else { return true }
        return compareTimestamps(lastActivityAt, seenAt) > 0
    }

    /// Compares two RFC 3339 timestamps by instant (falling back to lexical order if unparseable),
    /// so `2026-12-07T01:00:00Z` and `2026-12-07T01:00:00.000Z` compare equal.
    public static func compareTimestamps(_ lhs: String, _ rhs: String) -> Int {
        if let leftDate = TimeFormatter.parseISO8601(lhs),
            let rightDate = TimeFormatter.parseISO8601(rhs)
        {
            if leftDate < rightDate { return -1 }
            if leftDate > rightDate { return 1 }
            return 0
        }
        if lhs < rhs { return -1 }
        if lhs > rhs { return 1 }
        return 0
    }

    /// Returns the most urgent dot state among child sessions for a collapsed branch header.
    public static func mostUrgent(in states: [SessionDotState]) -> SessionDotState {
        var best: SessionDotState = .none
        for state in states where state.urgencyRank > best.urgencyRank {
            best = state
        }
        return best
    }
}

/// How an uploaded attachment is encoded into an ABP `session/prompt` part (`docs/architecture/api.md` §1.6 & `design/usecases/attachments.json`).
public enum AttachmentPartKind: Hashable, Sendable {
    /// Sent as an ABP `image` part so vision-capable models inspect pixels directly.
    case image
    /// Sent as an ABP `attachment` part (file path only).
    case attachment
}

/// Attachment capability reported by an agent via ABP `input.attachments@1`.
public struct AttachmentCapability: Hashable, Sendable {
    public static let defaultImageMIMEs: Set<String> = [
        "image/jpeg", "image/png", "image/webp", "image/gif",
    ]

    public let acceptsImages: Bool
    public let acceptsFiles: Bool
    public let supportedImageMIMEs: Set<String>
    public let maxImageBytes: Int64?
    public let maxFileBytes: Int64?
    public let maxBytes: Int64?
    public let maxCount: Int?

    public init(
        acceptsImages: Bool = true,
        acceptsFiles: Bool = true,
        supportedImageMIMEs: Set<String> = AttachmentCapability.defaultImageMIMEs,
        maxImageBytes: Int64? = 5 * 1_024 * 1_024,
        maxFileBytes: Int64? = nil,
        maxBytes: Int64? = nil,
        maxCount: Int? = SharedConstants.defaults.maxAttachmentsPerMessage
    ) {
        self.acceptsImages = acceptsImages
        self.acceptsFiles = acceptsFiles
        self.supportedImageMIMEs = Set(supportedImageMIMEs.map { $0.lowercased() })
        self.maxImageBytes = maxImageBytes
        self.maxFileBytes = maxFileBytes
        self.maxBytes = maxBytes
        self.maxCount = maxCount
    }

    /// Parses ABP's `input.attachments@1` capability entry, returning `nil` when absent (e.g. plain shell).
    public static func from(capabilities: Capabilities) -> AttachmentCapability? {
        guard let raw = capabilities["input.attachments@1"] else { return nil }
        let images = raw["images"]?.boolValue ?? true
        let files = raw["files"]?.boolValue ?? true
        let formats: Set<String>
        if let list = raw["image_formats"]?.arrayValue {
            let parsed = list.compactMap(\.stringValue).map { $0.lowercased() }
            formats = parsed.isEmpty ? defaultImageMIMEs : Set(parsed)
        } else {
            formats = defaultImageMIMEs
        }
        return AttachmentCapability(
            acceptsImages: images,
            acceptsFiles: files,
            supportedImageMIMEs: formats,
            maxImageBytes: raw["image_max_bytes"]?.intValue.map(Int64.init),
            maxFileBytes: raw["file_max_bytes"]?.intValue.map(Int64.init),
            maxBytes: raw["max_bytes"]?.intValue.map(Int64.init),
            maxCount: raw["max_count"]?.intValue
        )
    }
}

/// Validation result for attaching a file to a prompt (`design/usecases/attachments.json`).
public enum AttachmentDecision: Hashable, Sendable {
    case accepted(AttachmentPartKind)
    case tooLarge(maxBytes: Int64)
    case tooMany
    case unsupported
}

/// Pure rule choosing whether an attachment is sent as `image` or `attachment` (`design/usecases/attachments.json`).
public enum AttachmentRules {
    /// A new session has no `input.attachments@1` yet. `hosts/list` reports launch options, so the first
    /// message checks only the hub's size and count limits. Open sessions use their negotiated capability below.
    static func decide(
        mime: String, sizeBytes: Int64, sendAsFile: Bool, productLimits: SharedConstants, existingCount: Int
    ) -> AttachmentDecision {
        guard existingCount < productLimits.maxAttachmentsPerMessage else { return .tooMany }
        let maxBytes = Int64(productLimits.attachmentMaxBytes)
        guard sizeBytes <= maxBytes else { return .tooLarge(maxBytes: maxBytes) }
        return .accepted(!sendAsFile && mime.lowercased().hasPrefix("image/") ? .image : .attachment)
    }

    public static func decide(
        mime: String,
        sizeBytes: Int64,
        sendAsFile: Bool,
        capability: AttachmentCapability?,
        domainMaxBytes: Int64 = Int64(SharedConstants.defaults.attachmentMaxBytes),
        existingCount: Int = 0,
        productMaxCount: Int = SharedConstants.defaults.maxAttachmentsPerMessage
    ) -> AttachmentDecision {
        guard let capability else {
            return .unsupported
        }

        let effectiveMaxCount = min(capability.maxCount ?? productMaxCount, productMaxCount)
        if existingCount >= effectiveMaxCount {
            return .tooMany
        }

        let normalizedMIME = mime.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isSupportedImage =
            !sendAsFile && capability.acceptsImages && capability.supportedImageMIMEs.contains(normalizedMIME)

        let imageLimit = effectiveLimit(
            specific: capability.maxImageBytes,
            fallback: capability.maxBytes,
            domainMaxBytes: domainMaxBytes
        )

        if isSupportedImage, sizeBytes <= imageLimit {
            return .accepted(.image)
        }

        if capability.acceptsFiles {
            let fileLimit = effectiveLimit(
                specific: capability.maxFileBytes,
                fallback: capability.maxBytes,
                domainMaxBytes: domainMaxBytes
            )
            if sizeBytes > fileLimit {
                return .tooLarge(maxBytes: fileLimit)
            }
            return .accepted(.attachment)
        }

        if isSupportedImage, sizeBytes > imageLimit {
            return .tooLarge(maxBytes: imageLimit)
        }

        return .unsupported
    }

    private static func effectiveLimit(
        specific: Int64?,
        fallback: Int64?,
        domainMaxBytes: Int64
    ) -> Int64 {
        let capabilityLimit = specific ?? fallback ?? domainMaxBytes
        return min(capabilityLimit, domainMaxBytes)
    }
}

extension Session {
    var activeGoalText: String? {
        extras?.first {
            $0.key == "goal" && $0.status != "completed" && $0.status != "done" && $0.status != "cleared"
                && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }?.text
    }
}

extension Device {
    /// Whether the device's node is connected, which is what its sessions run on. `online` also counts the
    /// device's clients: a laptop whose app is open but whose node is down still has its sessions out of reach.
    public var nodeOnline: Bool { node?.online ?? false }
}

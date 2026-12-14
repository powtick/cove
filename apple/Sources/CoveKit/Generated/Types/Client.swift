// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A paired client app on a device.
public struct Client: Codable, Hashable, Sendable {
    public var id: String
    public var kind: ClientKind
    public var appVersion: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var pairedAt: Timestamp
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var lastSeenAt: Timestamp?
    public var online: Bool
    /// The client making this call.
    public var current: Bool

    public init(
        id: String,
        kind: ClientKind,
        appVersion: String,
        pairedAt: Timestamp,
        lastSeenAt: Timestamp? = nil,
        online: Bool,
        current: Bool
    ) {
        self.id = id
        self.kind = kind
        self.appVersion = appVersion
        self.pairedAt = pairedAt
        self.lastSeenAt = lastSeenAt
        self.online = online
        self.current = current
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case kind
        case appVersion = "app_version"
        case pairedAt = "paired_at"
        case lastSeenAt = "last_seen_at"
        case online
        case current
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.kind = try c.decode(ClientKind.self, forKey: .kind)
        self.appVersion = try c.decode(String.self, forKey: .appVersion)
        self.pairedAt = try c.decode(Timestamp.self, forKey: .pairedAt)
        self.lastSeenAt = try c.decodeIfPresent(Timestamp.self, forKey: .lastSeenAt)
        self.online = try c.decode(Bool.self, forKey: .online)
        self.current = try c.decode(Bool.self, forKey: .current)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.appVersion, forKey: .appVersion)
        try c.encode(self.pairedAt, forKey: .pairedAt)
        try c.encodeIfPresent(self.lastSeenAt, forKey: .lastSeenAt)
        try c.encode(self.online, forKey: .online)
        try c.encode(self.current, forKey: .current)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionMarkSeenParams: Codable, Hashable, Sendable {
    public var session: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var seenAt: Timestamp

    public init(session: String, seenAt: Timestamp) {
        self.session = session
        self.seenAt = seenAt
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case seenAt = "seen_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.seenAt = try c.decode(Timestamp.self, forKey: .seenAt)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.seenAt, forKey: .seenAt)
    }
}

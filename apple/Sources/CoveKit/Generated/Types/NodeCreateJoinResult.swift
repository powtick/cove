// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct NodeCreateJoinResult: Codable, Hashable, Sendable {
    public var command: String
    public var token: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var expiresAt: Timestamp

    public init(command: String, token: String, expiresAt: Timestamp) {
        self.command = command
        self.token = token
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey {
        case command
        case token
        case expiresAt = "expires_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.command = try c.decode(String.self, forKey: .command)
        self.token = try c.decode(String.self, forKey: .token)
        self.expiresAt = try c.decode(Timestamp.self, forKey: .expiresAt)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.command, forKey: .command)
        try c.encode(self.token, forKey: .token)
        try c.encode(self.expiresAt, forKey: .expiresAt)
    }
}

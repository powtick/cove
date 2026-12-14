// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ClientCreatePairingResult: Codable, Hashable, Sendable {
    public var code: String
    /// `connectLink()` with the code (`cove://connect?v=1&…&code=…`), drawn as the QR code.
    public var link: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var expiresAt: Timestamp

    public init(code: String, link: String, expiresAt: Timestamp) {
        self.code = code
        self.link = link
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey {
        case code
        case link
        case expiresAt = "expires_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.code = try c.decode(String.self, forKey: .code)
        self.link = try c.decode(String.self, forKey: .link)
        self.expiresAt = try c.decode(Timestamp.self, forKey: .expiresAt)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.code, forKey: .code)
        try c.encode(self.link, forKey: .link)
        try c.encode(self.expiresAt, forKey: .expiresAt)
    }
}

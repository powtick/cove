// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionKeysParams: Codable, Hashable, Sendable {
    public var session: String
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var keys: [String]

    public init(session: String, requestID: String, keys: [String]) {
        self.session = session
        self.requestID = requestID
        self.keys = keys
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case requestID = "request_id"
        case keys
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.keys = try c.decode([String].self, forKey: .keys)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.keys.count < 1 { throw schemaViolation("keys must have at least 1 elements", at: c.codingPath + [CodingKeys.keys]) }
        for e0 in self.keys {
            if e0.utf16.count < 1 { throw schemaViolation("keys elements must have at least 1 characters", at: c.codingPath + [CodingKeys.keys]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.keys, forKey: .keys)
    }
}

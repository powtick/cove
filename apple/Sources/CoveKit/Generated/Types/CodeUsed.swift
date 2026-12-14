// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct CodeUsed: Codable, Hashable, Sendable {
    public var kind: CodeUsed.Kind
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String

    public init(kind: CodeUsed.Kind, requestID: String) {
        self.kind = kind
        self.requestID = requestID
    }

    private enum CodingKeys: String, CodingKey {
        case kind
        case requestID = "request_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.kind = try c.decode(CodeUsed.Kind.self, forKey: .kind)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.requestID, forKey: .requestID)
    }

    public enum Kind: String, Codable, Hashable, Sendable, CaseIterable {
        case client
        case node
    }
}

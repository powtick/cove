// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginInstallParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var source: PluginSource
    /// Its short name; by default the manifest's id. Cannot be changed later.
    public var key: String?

    public init(requestID: String, source: PluginSource, key: String? = nil) {
        self.requestID = requestID
        self.source = source
        self.key = key
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case source
        case key
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.source = try c.decode(PluginSource.self, forKey: .source)
        self.key = try c.decodeIfPresent(String.self, forKey: .key)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if let v = self.key {
            if v.utf16.count > 20 { throw schemaViolation("key must have at most 20 characters", at: c.codingPath + [CodingKeys.key]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.source, forKey: .source)
        try c.encodeIfPresent(self.key, forKey: .key)
    }
}

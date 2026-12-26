// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLibraryAddParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var url: String

    public init(requestID: String, url: String) {
        self.requestID = requestID
        self.url = url
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case url
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.url = try c.decode(String.self, forKey: .url)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.url.utf16.count < 1 { throw schemaViolation("url must have at least 1 characters", at: c.codingPath + [CodingKeys.url]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.url, forKey: .url)
    }
}

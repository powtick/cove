// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginUpgradeParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    /// The plugin's id or short name.
    public var plugin: String
    public var source: PluginSource?

    public init(requestID: String, plugin: String, source: PluginSource? = nil) {
        self.requestID = requestID
        self.plugin = plugin
        self.source = source
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case plugin
        case source
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.source = try c.decodeIfPresent(PluginSource.self, forKey: .source)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.source, forKey: .source)
    }
}

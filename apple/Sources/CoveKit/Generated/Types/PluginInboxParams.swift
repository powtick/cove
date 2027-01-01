// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginInboxParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var type: String
    public var enabled: Bool
    public var sources: [String]?

    public init(
        requestID: String,
        plugin: String,
        account: String? = nil,
        type: String,
        enabled: Bool,
        sources: [String]? = nil
    ) {
        self.requestID = requestID
        self.plugin = plugin
        self.account = account
        self.type = type
        self.enabled = enabled
        self.sources = sources
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case plugin
        case account
        case type
        case enabled
        case sources
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.type = try c.decode(String.self, forKey: .type)
        self.enabled = try c.decode(Bool.self, forKey: .enabled)
        self.sources = try c.decodeIfPresent([String].self, forKey: .sources)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
        if let v = self.sources {
            for e0 in v {
                if e0.utf16.count < 1 { throw schemaViolation("sources elements must have at least 1 characters", at: c.codingPath + [CodingKeys.sources]) }
            }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.type, forKey: .type)
        try c.encode(self.enabled, forKey: .enabled)
        try c.encodeIfPresent(self.sources, forKey: .sources)
    }
}

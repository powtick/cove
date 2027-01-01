// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginSendTestParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String?
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var type: String

    public init(requestID: String? = nil, plugin: String, account: String? = nil, type: String) {
        self.requestID = requestID
        self.plugin = plugin
        self.account = account
        self.type = type
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case plugin
        case account
        case type
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decodeIfPresent(String.self, forKey: .requestID)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.type = try c.decode(String.self, forKey: .type)
        if let v = self.requestID {
            if v.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.requestID, forKey: .requestID)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.type, forKey: .type)
    }
}

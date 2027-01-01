// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginConfigOptionsParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var key: String

    public init(plugin: String, account: String? = nil, key: String) {
        self.plugin = plugin
        self.account = account
        self.key = key
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case key
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.key = try c.decode(String.self, forKey: .key)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if self.key.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.key, forKey: .key)
    }
}

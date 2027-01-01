// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginSignOutParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var deleteData: Bool?

    public init(plugin: String, account: String? = nil, deleteData: Bool? = nil) {
        self.plugin = plugin
        self.account = account
        self.deleteData = deleteData
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case deleteData = "delete_data"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.deleteData = try c.decodeIfPresent(Bool.self, forKey: .deleteData)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.deleteData, forKey: .deleteData)
    }
}

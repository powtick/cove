// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginRemoveParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    /// Its data folder too. By default that stays for the next time a plugin has this short name.
    public var deleteData: Bool?

    public init(plugin: String, deleteData: Bool? = nil) {
        self.plugin = plugin
        self.deleteData = deleteData
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case deleteData = "delete_data"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.deleteData = try c.decodeIfPresent(Bool.self, forKey: .deleteData)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.deleteData, forKey: .deleteData)
    }
}

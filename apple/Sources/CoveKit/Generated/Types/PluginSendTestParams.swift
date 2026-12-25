// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginSendTestParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var type: String

    public init(plugin: String, type: String) {
        self.plugin = plugin
        self.type = type
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case type
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.type = try c.decode(String.self, forKey: .type)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.type, forKey: .type)
    }
}

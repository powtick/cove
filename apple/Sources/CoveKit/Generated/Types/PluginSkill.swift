// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginSkill: Codable, Hashable, Sendable {
    /// The plugin's short name.
    public var plugin: String
    /// Its `SKILL.md`.
    public var text: String

    public init(plugin: String, text: String) {
        self.plugin = plugin
        self.text = text
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case text
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.text = try c.decode(String.self, forKey: .text)
        if self.plugin.utf16.count > 20 { throw schemaViolation("plugin must have at most 20 characters", at: c.codingPath + [CodingKeys.plugin]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.text, forKey: .text)
    }
}

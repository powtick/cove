// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginUpdateParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int
    /// By field key: a string (`text`, `select`), a boolean (`switch`) or a list of strings
    /// (`list`).
    public var settings: JSONObject?
    public var enabled: Bool?

    public init(plugin: String, version: Int, settings: JSONObject? = nil, enabled: Bool? = nil) {
        self.plugin = plugin
        self.version = version
        self.settings = settings
        self.enabled = enabled
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case version
        case settings
        case enabled
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.version = try c.decode(Int.self, forKey: .version)
        self.settings = try c.decodeIfPresent(JSONObject.self, forKey: .settings)
        self.enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.version, forKey: .version)
        try c.encodeIfPresent(self.settings, forKey: .settings)
        try c.encodeIfPresent(self.enabled, forKey: .enabled)
    }
}

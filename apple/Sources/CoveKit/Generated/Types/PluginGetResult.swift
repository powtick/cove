// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginGetResult: Codable, Hashable, Sendable {
    public var plugin: Plugin
    public var manifest: PluginManifest
    /// By field key: a string (`text`, `select`), a boolean (`switch`) or a list of strings
    /// (`list`).
    public var settings: JSONObject
    /// It has something in its data folder.
    public var hasData: Bool?

    public init(plugin: Plugin, manifest: PluginManifest, settings: JSONObject, hasData: Bool? = nil) {
        self.plugin = plugin
        self.manifest = manifest
        self.settings = settings
        self.hasData = hasData
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case manifest
        case settings
        case hasData = "has_data"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(Plugin.self, forKey: .plugin)
        self.manifest = try c.decode(PluginManifest.self, forKey: .manifest)
        self.settings = try c.decode(JSONObject.self, forKey: .settings)
        self.hasData = try c.decodeIfPresent(Bool.self, forKey: .hasData)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.manifest, forKey: .manifest)
        try c.encode(self.settings, forKey: .settings)
        try c.encodeIfPresent(self.hasData, forKey: .hasData)
    }
}

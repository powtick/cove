// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginInstallResult: Codable, Hashable, Sendable {
    public var plugin: Plugin

    public init(plugin: Plugin) {
        self.plugin = plugin
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(Plugin.self, forKey: .plugin)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
    }
}

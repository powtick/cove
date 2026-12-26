// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLoginCancelParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var login: String

    public init(plugin: String, login: String) {
        self.plugin = plugin
        self.login = login
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case login
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.login = try c.decode(String.self, forKey: .login)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if self.login.utf16.count < 1 { throw schemaViolation("login must have at least 1 characters", at: c.codingPath + [CodingKeys.login]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.login, forKey: .login)
    }
}

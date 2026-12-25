// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLoginAnswerParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var login: String
    public var turn: Int
    public var values: [String: String]

    public init(plugin: String, login: String, turn: Int, values: [String: String]) {
        self.plugin = plugin
        self.login = login
        self.turn = turn
        self.values = values
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case login
        case turn
        case values
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.login = try c.decode(String.self, forKey: .login)
        self.turn = try c.decode(Int.self, forKey: .turn)
        self.values = try c.decode([String: String].self, forKey: .values)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if self.login.utf16.count < 1 { throw schemaViolation("login must have at least 1 characters", at: c.codingPath + [CodingKeys.login]) }
        if self.turn < 1 { throw schemaViolation("turn must be at least 1", at: c.codingPath + [CodingKeys.turn]) }
        if self.turn > 9007199254740991 { throw schemaViolation("turn must be at most 9007199254740991", at: c.codingPath + [CodingKeys.turn]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.login, forKey: .login)
        try c.encode(self.turn, forKey: .turn)
        try c.encode(self.values, forKey: .values)
    }
}

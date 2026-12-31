// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginApprovalResult: Codable, Hashable, Sendable {
    public var plugin: String
    public var account: String?
    public var title: String
    public var body: String

    public init(plugin: String, account: String? = nil, title: String, body: String) {
        self.plugin = plugin
        self.account = account
        self.title = title
        self.body = body
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case title
        case body
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.title = try c.decode(String.self, forKey: .title)
        self.body = try c.decode(String.self, forKey: .body)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.title, forKey: .title)
        try c.encode(self.body, forKey: .body)
    }
}

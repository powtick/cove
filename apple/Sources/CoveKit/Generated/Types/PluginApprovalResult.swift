// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginApprovalResult: Codable, Hashable, Sendable {
    public var plugin: String
    public var account: String?
    public var device: String?
    public var title: String
    public var verb: String?
    public var danger: Bool?
    public var blocks: [CardBlock]

    public init(
        plugin: String,
        account: String? = nil,
        device: String? = nil,
        title: String,
        verb: String? = nil,
        danger: Bool? = nil,
        blocks: [CardBlock]
    ) {
        self.plugin = plugin
        self.account = account
        self.device = device
        self.title = title
        self.verb = verb
        self.danger = danger
        self.blocks = blocks
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case device
        case title
        case verb
        case danger
        case blocks
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.device = try c.decodeIfPresent(String.self, forKey: .device)
        self.title = try c.decode(String.self, forKey: .title)
        self.verb = try c.decodeIfPresent(String.self, forKey: .verb)
        self.danger = try c.decodeIfPresent(Bool.self, forKey: .danger)
        self.blocks = try c.decode([CardBlock].self, forKey: .blocks)
        if self.title.utf16.count > 4096 { throw schemaViolation("title must have at most 4096 characters", at: c.codingPath + [CodingKeys.title]) }
        if let v = self.verb {
            if v.utf16.count > 16 { throw schemaViolation("verb must have at most 16 characters", at: c.codingPath + [CodingKeys.verb]) }
        }
        if self.blocks.count < 1 { throw schemaViolation("blocks must have at least 1 elements", at: c.codingPath + [CodingKeys.blocks]) }
        if self.blocks.count > 64 { throw schemaViolation("blocks must have at most 64 elements", at: c.codingPath + [CodingKeys.blocks]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.device, forKey: .device)
        try c.encode(self.title, forKey: .title)
        try c.encodeIfPresent(self.verb, forKey: .verb)
        try c.encodeIfPresent(self.danger, forKey: .danger)
        try c.encode(self.blocks, forKey: .blocks)
    }
}

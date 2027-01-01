// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginActor: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    /// Provider account ID on a source selector.
    public var account: String?
    public var me: Bool?
    public var trusted: Bool?

    public init(id: String, name: String, account: String? = nil, me: Bool? = nil, trusted: Bool? = nil) {
        self.id = id
        self.name = name
        self.account = account
        self.me = me
        self.trusted = trusted
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case account
        case me
        case trusted
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.me = try c.decodeIfPresent(Bool.self, forKey: .me)
        self.trusted = try c.decodeIfPresent(Bool.self, forKey: .trusted)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.me, forKey: .me)
        try c.encodeIfPresent(self.trusted, forKey: .trusted)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginInboxRule: Codable, Hashable, Sendable {
    public var type: String
    public var account: String?
    /// All sources if absent.
    public var sources: [PluginAccount]?

    public init(type: String, account: String? = nil, sources: [PluginAccount]? = nil) {
        self.type = type
        self.account = account
        self.sources = sources
    }

    private enum CodingKeys: String, CodingKey {
        case type
        case account
        case sources
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.type = try c.decode(String.self, forKey: .type)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.sources = try c.decodeIfPresent([PluginAccount].self, forKey: .sources)
        if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if let v = self.sources {
            if v.count < 1 { throw schemaViolation("sources must have at least 1 elements", at: c.codingPath + [CodingKeys.sources]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.type, forKey: .type)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.sources, forKey: .sources)
    }
}

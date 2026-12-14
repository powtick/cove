// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelMenuParams: Codable, Hashable, Sendable {
    public var device: String
    public var agent: String
    public var provider: String?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(device: String, agent: String, provider: String? = nil, after: String? = nil, limit: Int? = nil) {
        self.device = device
        self.agent = agent
        self.provider = provider
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case agent
        case provider
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.provider = try c.decodeIfPresent(String.self, forKey: .provider)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if self.agent.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
        if let v = self.provider {
            if v.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
        }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.agent, forKey: .agent)
        try c.encodeIfPresent(self.provider, forKey: .provider)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

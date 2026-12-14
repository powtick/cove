// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProviderCreateParams: Codable, Hashable, Sendable {
    public var name: String
    public var configText: String
    public var apiKey: String?
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var agent: String

    public init(name: String, configText: String, apiKey: String? = nil, requestID: String, agent: String) {
        self.name = name
        self.configText = configText
        self.apiKey = apiKey
        self.requestID = requestID
        self.agent = agent
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case configText = "config_text"
        case apiKey = "api_key"
        case requestID = "request_id"
        case agent
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.configText = try c.decode(String.self, forKey: .configText)
        self.apiKey = try c.decodeIfPresent(String.self, forKey: .apiKey)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.agent = try c.decode(String.self, forKey: .agent)
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.agent.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.configText, forKey: .configText)
        try c.encodeIfPresent(self.apiKey, forKey: .apiKey)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.agent, forKey: .agent)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProviderUpdateParams: Codable, Hashable, Sendable {
    public var name: String?
    public var configText: String?
    public var apiKey: String?
    public var provider: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(name: String? = nil, configText: String? = nil, apiKey: String? = nil, provider: String, version: Int) {
        self.name = name
        self.configText = configText
        self.apiKey = apiKey
        self.provider = provider
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case configText = "config_text"
        case apiKey = "api_key"
        case provider
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decodeIfPresent(String.self, forKey: .name)
        self.configText = try c.decodeIfPresent(String.self, forKey: .configText)
        self.apiKey = try c.decodeIfPresent(String.self, forKey: .apiKey)
        self.provider = try c.decode(String.self, forKey: .provider)
        self.version = try c.decode(Int.self, forKey: .version)
        if let v = self.name {
            if v.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        }
        if self.provider.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.name, forKey: .name)
        try c.encodeIfPresent(self.configText, forKey: .configText)
        try c.encodeIfPresent(self.apiKey, forKey: .apiKey)
        try c.encode(self.provider, forKey: .provider)
        try c.encode(self.version, forKey: .version)
    }
}

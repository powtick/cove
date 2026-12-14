// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct Provider: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var agent: String
    /// Normalized native configuration with all credentials removed.
    public var configText: String
    public var keyLast4: String?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var createdAt: Timestamp
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(
        id: String,
        name: String,
        agent: String,
        configText: String,
        keyLast4: String? = nil,
        createdAt: Timestamp,
        version: Int
    ) {
        self.id = id
        self.name = name
        self.agent = agent
        self.configText = configText
        self.keyLast4 = keyLast4
        self.createdAt = createdAt
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case agent
        case configText = "config_text"
        case keyLast4 = "key_last4"
        case createdAt = "created_at"
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.configText = try c.decode(String.self, forKey: .configText)
        self.keyLast4 = try c.decodeIfPresent(String.self, forKey: .keyLast4)
        self.createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.agent, forKey: .agent)
        try c.encode(self.configText, forKey: .configText)
        try c.encodeIfPresent(self.keyLast4, forKey: .keyLast4)
        try c.encode(self.createdAt, forKey: .createdAt)
        try c.encode(self.version, forKey: .version)
    }
}

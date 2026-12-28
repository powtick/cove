// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicRenameParams: Codable, Hashable, Sendable {
    public var topic: String
    public var name: TopicName
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(topic: String, name: TopicName, version: Int) {
        self.topic = topic
        self.name = name
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case topic
        case name
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(String.self, forKey: .topic)
        self.name = try c.decode(TopicName.self, forKey: .name)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.topic.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.version, forKey: .version)
    }
}

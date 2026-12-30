// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicReposParams: Codable, Hashable, Sendable {
    public var topic: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int
    public var repos: [TopicRepoInput]

    public init(topic: String, version: Int, repos: [TopicRepoInput]) {
        self.topic = topic
        self.version = version
        self.repos = repos
    }

    private enum CodingKeys: String, CodingKey {
        case topic
        case version
        case repos
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(String.self, forKey: .topic)
        self.version = try c.decode(Int.self, forKey: .version)
        self.repos = try c.decode([TopicRepoInput].self, forKey: .repos)
        if self.topic.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        if self.repos.count > 200 { throw schemaViolation("repos must have at most 200 elements", at: c.codingPath + [CodingKeys.repos]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
        try c.encode(self.version, forKey: .version)
        try c.encode(self.repos, forKey: .repos)
    }
}

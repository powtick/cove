// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicCreateParams: Codable, Hashable, Sendable {
    public var session: String
    public var name: TopicName
    public var repos: [TopicRepoInput]?

    public init(session: String, name: TopicName, repos: [TopicRepoInput]? = nil) {
        self.session = session
        self.name = name
        self.repos = repos
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case name
        case repos
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.name = try c.decode(TopicName.self, forKey: .name)
        self.repos = try c.decodeIfPresent([TopicRepoInput].self, forKey: .repos)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if let v = self.repos {
            if v.count > 200 { throw schemaViolation("repos must have at most 200 elements", at: c.codingPath + [CodingKeys.repos]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.repos, forKey: .repos)
    }
}

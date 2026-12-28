// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicGetResult: Codable, Hashable, Sendable {
    public var topic: SessionTopic
    public var sessions: [TopicMember]

    public init(topic: SessionTopic, sessions: [TopicMember]) {
        self.topic = topic
        self.sessions = sessions
    }

    private enum CodingKeys: String, CodingKey {
        case topic
        case sessions
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(SessionTopic.self, forKey: .topic)
        self.sessions = try c.decode([TopicMember].self, forKey: .sessions)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
        try c.encode(self.sessions, forKey: .sessions)
    }
}

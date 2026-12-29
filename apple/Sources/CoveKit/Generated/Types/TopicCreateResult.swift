// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicCreateResult: Codable, Hashable, Sendable {
    public var topic: SessionTopic

    public init(topic: SessionTopic) {
        self.topic = topic
    }

    private enum CodingKeys: String, CodingKey {
        case topic
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(SessionTopic.self, forKey: .topic)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
    }
}

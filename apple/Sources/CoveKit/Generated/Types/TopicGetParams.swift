// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicGetParams: Codable, Hashable, Sendable {
    /// On the CLI, an id or a name.
    public var topic: String

    public init(topic: String) {
        self.topic = topic
    }

    private enum CodingKeys: String, CodingKey {
        case topic
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(String.self, forKey: .topic)
        if self.topic.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
    }
}

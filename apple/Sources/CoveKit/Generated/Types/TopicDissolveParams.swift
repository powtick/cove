// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicDissolveParams: Codable, Hashable, Sendable {
    public var topic: String
    public var closeSessions: Bool

    public init(topic: String, closeSessions: Bool) {
        self.topic = topic
        self.closeSessions = closeSessions
    }

    private enum CodingKeys: String, CodingKey {
        case topic
        case closeSessions = "close_sessions"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.topic = try c.decode(String.self, forKey: .topic)
        self.closeSessions = try c.decode(Bool.self, forKey: .closeSessions)
        if self.topic.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.topic, forKey: .topic)
        try c.encode(self.closeSessions, forKey: .closeSessions)
    }
}

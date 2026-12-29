// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct UnwatchParams: Codable, Hashable, Sendable {
    public var subscriptions: [UnwatchParams.Subscription]

    public init(subscriptions: [UnwatchParams.Subscription]) {
        self.subscriptions = subscriptions
    }

    private enum CodingKeys: String, CodingKey {
        case subscriptions
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.subscriptions = try c.decode([UnwatchParams.Subscription].self, forKey: .subscriptions)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.subscriptions, forKey: .subscriptions)
    }

    public struct Subscription: Codable, Hashable, Sendable {
        public var topic: UnwatchParams.Subscription.Topic
        /// The task or plugin of a keyed topic.
        public var key: String?

        public init(topic: UnwatchParams.Subscription.Topic, key: String? = nil) {
            self.topic = topic
            self.key = key
        }

        private enum CodingKeys: String, CodingKey {
            case topic
            case key
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.topic = try c.decode(UnwatchParams.Subscription.Topic.self, forKey: .topic)
            self.key = try c.decodeIfPresent(String.self, forKey: .key)
            if let v = self.key {
                if v.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.topic, forKey: .topic)
            try c.encodeIfPresent(self.key, forKey: .key)
        }

        public enum Topic: String, Codable, Hashable, Sendable, CaseIterable {
            case sessions
            case devices
            case deviceResources = "device_resources"
            case domain
            case worktrees
            case services
            case tasks
            case taskRuns = "task_runs"
            case plugins
            case pluginEvents = "plugin_events"
            case sessionTopics = "session_topics"
            case inbox
        }
    }
}

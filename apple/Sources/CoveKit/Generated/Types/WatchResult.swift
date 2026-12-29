// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct WatchResult: Codable, Hashable, Sendable {
    public var subscriptions: [WatchResult.Subscription]

    public init(subscriptions: [WatchResult.Subscription]) {
        self.subscriptions = subscriptions
    }

    private enum CodingKeys: String, CodingKey {
        case subscriptions
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.subscriptions = try c.decode([WatchResult.Subscription].self, forKey: .subscriptions)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.subscriptions, forKey: .subscriptions)
    }

    public struct Subscription: Codable, Hashable, Sendable {
        public var topic: WatchResult.Subscription.Topic
        /// The task or plugin of a keyed topic.
        public var key: String?
        public var cursor: Cursor
        /// Changes since `after` are gone (hub restarted or too old): read the list again.
        public var reset: Bool

        public init(topic: WatchResult.Subscription.Topic, key: String? = nil, cursor: Cursor, reset: Bool) {
            self.topic = topic
            self.key = key
            self.cursor = cursor
            self.reset = reset
        }

        private enum CodingKeys: String, CodingKey {
            case topic
            case key
            case cursor
            case reset
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.topic = try c.decode(WatchResult.Subscription.Topic.self, forKey: .topic)
            self.key = try c.decodeIfPresent(String.self, forKey: .key)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.reset = try c.decode(Bool.self, forKey: .reset)
            if let v = self.key {
                if v.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.topic, forKey: .topic)
            try c.encodeIfPresent(self.key, forKey: .key)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encode(self.reset, forKey: .reset)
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

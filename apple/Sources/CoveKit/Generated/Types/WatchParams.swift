// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct WatchParams: Codable, Hashable, Sendable {
    public var subscriptions: [WatchParams.Subscription]

    public init(subscriptions: [WatchParams.Subscription]) {
        self.subscriptions = subscriptions
    }

    private enum CodingKeys: String, CodingKey {
        case subscriptions
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.subscriptions = try c.decode([WatchParams.Subscription].self, forKey: .subscriptions)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.subscriptions, forKey: .subscriptions)
    }

    public struct Subscription: Codable, Hashable, Sendable {
        public var topic: WatchParams.Subscription.Topic
        /// The task or plugin of a keyed topic.
        public var key: String?
        public var after: Cursor?
        /// `device_resources`: samples every 5 s instead of every 60 s while the device screen is
        /// in view.
        public var live: Bool?

        public init(
            topic: WatchParams.Subscription.Topic,
            key: String? = nil,
            after: Cursor? = nil,
            live: Bool? = nil
        ) {
            self.topic = topic
            self.key = key
            self.after = after
            self.live = live
        }

        private enum CodingKeys: String, CodingKey {
            case topic
            case key
            case after
            case live
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.topic = try c.decode(WatchParams.Subscription.Topic.self, forKey: .topic)
            self.key = try c.decodeIfPresent(String.self, forKey: .key)
            self.after = try c.decodeIfPresent(Cursor.self, forKey: .after)
            self.live = try c.decodeIfPresent(Bool.self, forKey: .live)
            if let v = self.key {
                if v.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.topic, forKey: .topic)
            try c.encodeIfPresent(self.key, forKey: .key)
            try c.encodeIfPresent(self.after, forKey: .after)
            try c.encodeIfPresent(self.live, forKey: .live)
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

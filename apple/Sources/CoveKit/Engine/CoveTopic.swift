import AgentBridgeKit
import Foundation

/// Known `_cove/watch` topic names (`backend/src/ops/watch.ts`).
public enum CoveTopic: String, CaseIterable, Hashable, Sendable, Codable, CustomStringConvertible {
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
    /// The domain's topics (「话题」); every other name here is one to subscribe to.
    case sessionTopics = "session_topics"
    case inbox

    public var description: String { rawValue }

    /// Whether this topic requires a `key` parameter (a task or plugin id).
    public var requiresKey: Bool {
        switch self {
        case .taskRuns, .pluginEvents:
            return true
        default:
            return false
        }
    }

    /// The hub module the topic belongs to; `nil` for the core topics every hub has.
    public var module: HubModule? {
        switch self {
        case .tasks, .taskRuns: return .automations
        case .plugins, .pluginEvents: return .plugins
        case .sessionTopics: return .topics
        case .inbox: return .inbox
        case .sessions, .devices, .deviceResources, .domain, .worktrees, .services: return nil
        }
    }

    /// Whether the hub replays missed changes from a cursor for this topic.
    public var supportsReplay: Bool {
        self != .deviceResources
    }

    public var watchParamTopic: WatchParams.Subscription.Topic {
        switch self {
        case .sessions: return .sessions
        case .devices: return .devices
        case .deviceResources: return .deviceResources
        case .domain: return .domain
        case .worktrees: return .worktrees
        case .services: return .services
        case .tasks: return .tasks
        case .taskRuns: return .taskRuns
        case .plugins: return .plugins
        case .pluginEvents: return .pluginEvents
        case .sessionTopics: return .sessionTopics
        case .inbox: return .inbox
        }
    }

    public var unwatchParamTopic: UnwatchParams.Subscription.Topic {
        switch self {
        case .sessions: return .sessions
        case .devices: return .devices
        case .deviceResources: return .deviceResources
        case .domain: return .domain
        case .worktrees: return .worktrees
        case .services: return .services
        case .tasks: return .tasks
        case .taskRuns: return .taskRuns
        case .plugins: return .plugins
        case .pluginEvents: return .pluginEvents
        case .sessionTopics: return .sessionTopics
        case .inbox: return .inbox
        }
    }

    public init(watchParamTopic: WatchParams.Subscription.Topic) {
        switch watchParamTopic {
        case .sessions: self = .sessions
        case .devices: self = .devices
        case .deviceResources: self = .deviceResources
        case .domain: self = .domain
        case .worktrees: self = .worktrees
        case .services: self = .services
        case .tasks: self = .tasks
        case .taskRuns: self = .taskRuns
        case .plugins: self = .plugins
        case .pluginEvents: self = .pluginEvents
        case .sessionTopics: self = .sessionTopics
        case .inbox: self = .inbox
        }
    }

    public init(watchResultTopic: WatchResult.Subscription.Topic) {
        switch watchResultTopic {
        case .sessions: self = .sessions
        case .devices: self = .devices
        case .deviceResources: self = .deviceResources
        case .domain: self = .domain
        case .worktrees: self = .worktrees
        case .services: self = .services
        case .tasks: self = .tasks
        case .taskRuns: self = .taskRuns
        case .plugins: self = .plugins
        case .pluginEvents: self = .pluginEvents
        case .sessionTopics: self = .sessionTopics
        case .inbox: self = .inbox
        }
    }
}

/// Unique key identifying a single topic subscription (`topic` + optional `key`).
public struct TopicKey: Hashable, Sendable, Codable {
    public let topic: CoveTopic
    public let key: String?

    public init(topic: CoveTopic, key: String? = nil) {
        self.topic = topic
        self.key = key
    }

    public init(watchResult: WatchResult.Subscription) {
        self.topic = CoveTopic(watchResultTopic: watchResult.topic)
        self.key = watchResult.key
    }

    /// Stable composite key for SQLite storage (`"<topic>"` or `"<topic>:<key>"`).
    public var storageKey: String {
        if let key {
            return "\(topic.rawValue):\(key)"
        }
        return topic.rawValue
    }
}

extension ChangedParams {
    /// Subscription key identifying which watched topic this change belongs to, or `nil` for unknown topics.
    public var topicKey: TopicKey? {
        switch self {
        case .sessions: return TopicKey(topic: .sessions)
        case .devices: return TopicKey(topic: .devices)
        case .deviceResources: return TopicKey(topic: .deviceResources)
        case .domain: return TopicKey(topic: .domain)
        case .worktrees: return TopicKey(topic: .worktrees)
        case .services: return TopicKey(topic: .services)
        case .tasks: return TopicKey(topic: .tasks)
        case .taskRuns(let payload): return TopicKey(topic: .taskRuns, key: payload.key)
        case .plugins: return TopicKey(topic: .plugins)
        case .pluginEvents(let payload): return TopicKey(topic: .pluginEvents, key: payload.key)
        case .sessionTopics: return TopicKey(topic: .sessionTopics)
        case .inbox: return TopicKey(topic: .inbox)
        case .unknown: return nil
        }
    }

    /// Cursor attached to this change notification, or `nil` for unknown topics without a valid cursor.
    public var cursor: Cursor? {
        switch self {
        case .sessions(let p): return p.cursor
        case .devices(let p): return p.cursor
        case .deviceResources(let p): return p.cursor
        case .domain(let p): return p.cursor
        case .worktrees(let p): return p.cursor
        case .services(let p): return p.cursor
        case .tasks(let p): return p.cursor
        case .taskRuns(let p): return p.cursor
        case .plugins(let p): return p.cursor
        case .pluginEvents(let p): return p.cursor
        case .sessionTopics(let p): return p.cursor
        case .inbox(let p): return p.cursor
        case .unknown: return nil
        }
    }
}

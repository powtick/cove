// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A change on a subscribed topic. Clients keep topics they do not know as unknown.
public enum ChangedParams: Codable, Hashable, Sendable {
    case sessions(ChangedParams.Sessions)
    case devices(ChangedParams.Devices)
    case deviceResources(ChangedParams.DeviceResources)
    case domain(ChangedParams.DomainParams)
    case worktrees(ChangedParams.Worktrees)
    case services(ChangedParams.Services)
    case tasks(ChangedParams.Tasks)
    case taskRuns(ChangedParams.TaskRuns)
    case plugins(ChangedParams.Plugins)
    case pluginEvents(ChangedParams.PluginEvents)
    case sessionTopics(ChangedParams.SessionTopics)
    case inbox(ChangedParams.Inbox)
    /// A `topic` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `topic` of this value.
    public var topic: String {
        switch self {
        case .sessions: return "sessions"
        case .devices: return "devices"
        case .deviceResources: return "device_resources"
        case .domain: return "domain"
        case .worktrees: return "worktrees"
        case .services: return "services"
        case .tasks: return "tasks"
        case .taskRuns: return "task_runs"
        case .plugins: return "plugins"
        case .pluginEvents: return "plugin_events"
        case .sessionTopics: return "session_topics"
        case .inbox: return "inbox"
        case .unknown(let value): return value["topic"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("topic"))
        if let known = try ChangedParams(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "sessions":
            self = .sessions(try ChangedParams.Sessions(from: decoder))
        case "devices":
            self = .devices(try ChangedParams.Devices(from: decoder))
        case "device_resources":
            self = .deviceResources(try ChangedParams.DeviceResources(from: decoder))
        case "domain":
            self = .domain(try ChangedParams.DomainParams(from: decoder))
        case "worktrees":
            self = .worktrees(try ChangedParams.Worktrees(from: decoder))
        case "services":
            self = .services(try ChangedParams.Services(from: decoder))
        case "tasks":
            self = .tasks(try ChangedParams.Tasks(from: decoder))
        case "task_runs":
            self = .taskRuns(try ChangedParams.TaskRuns(from: decoder))
        case "plugins":
            self = .plugins(try ChangedParams.Plugins(from: decoder))
        case "plugin_events":
            self = .pluginEvents(try ChangedParams.PluginEvents(from: decoder))
        case "session_topics":
            self = .sessionTopics(try ChangedParams.SessionTopics(from: decoder))
        case "inbox":
            self = .inbox(try ChangedParams.Inbox(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .sessions(let value):
            try value.encode(to: encoder)
        case .devices(let value):
            try value.encode(to: encoder)
        case .deviceResources(let value):
            try value.encode(to: encoder)
        case .domain(let value):
            try value.encode(to: encoder)
        case .worktrees(let value):
            try value.encode(to: encoder)
        case .services(let value):
            try value.encode(to: encoder)
        case .tasks(let value):
            try value.encode(to: encoder)
        case .taskRuns(let value):
            try value.encode(to: encoder)
        case .plugins(let value):
            try value.encode(to: encoder)
        case .pluginEvents(let value):
            try value.encode(to: encoder)
        case .sessionTopics(let value):
            try value.encode(to: encoder)
        case .inbox(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Sessions: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [CoveSession]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [CoveSession]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([CoveSession].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("sessions", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct Devices: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [Device]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [Device]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([Device].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("devices", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct DeviceResources: Codable, Hashable, Sendable {
        public var cursor: Cursor
        /// Only the devices whose sample changed, by device id.
        public var value: [String: Resources]

        public init(cursor: Cursor, value: [String: Resources]) {
            self.cursor = cursor
            self.value = value
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case value
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.value = try c.decode([String: Resources].self, forKey: .value)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("device_resources", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encode(self.value, forKey: .value)
        }
    }

    public struct DomainParams: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var value: Domain

        public init(cursor: Cursor, value: Domain) {
            self.cursor = cursor
            self.value = value
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case value
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.value = try c.decode(Domain.self, forKey: .value)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("domain", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encode(self.value, forKey: .value)
        }
    }

    public struct Worktrees: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [CoveWorkspace]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [CoveWorkspace]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([CoveWorkspace].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("worktrees", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct Services: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [Provider]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [Provider]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([Provider].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("services", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct Tasks: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [CoveTask]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [CoveTask]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([CoveTask].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("tasks", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct TaskRuns: Codable, Hashable, Sendable {
        public var cursor: Cursor
        /// The task or plugin of a keyed topic.
        public var key: String
        public var upserts: [TaskRun]?
        public var removes: [String]?

        public init(cursor: Cursor, key: String, upserts: [TaskRun]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.key = key
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case key
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.key = try c.decode(String.self, forKey: .key)
            self.upserts = try c.decodeIfPresent([TaskRun].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if self.key.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("task_runs", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encode(self.key, forKey: .key)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct Plugins: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [Plugin]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [Plugin]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([Plugin].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("plugins", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct PluginEvents: Codable, Hashable, Sendable {
        public var cursor: Cursor
        /// The task or plugin of a keyed topic.
        public var key: String
        public var upserts: [PluginEvent]?
        public var removes: [String]?

        public init(cursor: Cursor, key: String, upserts: [PluginEvent]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.key = key
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case key
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.key = try c.decode(String.self, forKey: .key)
            self.upserts = try c.decodeIfPresent([PluginEvent].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if self.key.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("plugin_events", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encode(self.key, forKey: .key)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct SessionTopics: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [SessionTopic]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [SessionTopic]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([SessionTopic].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("session_topics", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }

    public struct Inbox: Codable, Hashable, Sendable {
        public var cursor: Cursor
        public var upserts: [InboxEntry]?
        public var removes: [String]?

        public init(cursor: Cursor, upserts: [InboxEntry]? = nil, removes: [String]? = nil) {
            self.cursor = cursor
            self.upserts = upserts
            self.removes = removes
        }

        private enum CodingKeys: String, CodingKey {
            case cursor
            case upserts
            case removes
            case _tag = "topic"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cursor = try c.decode(Cursor.self, forKey: .cursor)
            self.upserts = try c.decodeIfPresent([InboxEntry].self, forKey: .upserts)
            self.removes = try c.decodeIfPresent([String].self, forKey: .removes)
            if let v = self.removes {
                for e0 in v {
                    if e0.utf16.count < 1 { throw schemaViolation("removes elements must have at least 1 characters", at: c.codingPath + [CodingKeys.removes]) }
                }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("inbox", forKey: ._tag)
            try c.encode(self.cursor, forKey: .cursor)
            try c.encodeIfPresent(self.upserts, forKey: .upserts)
            try c.encodeIfPresent(self.removes, forKey: .removes)
        }
    }
}

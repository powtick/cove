// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginDeliverParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var events: [String]?
    public var text: String?
    public var target: PluginDeliverParams.Target
    public var entry: String?
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int?
    /// Send the entry through this event without enumerating members or supplying a version.
    public var through: String?
    /// The previous input_id the person saw. Reuse that selection or supply a subset in events.
    public var again: String?

    public init(
        requestID: String,
        events: [String]? = nil,
        text: String? = nil,
        target: PluginDeliverParams.Target,
        entry: String? = nil,
        version: Int? = nil,
        through: String? = nil,
        again: String? = nil
    ) {
        self.requestID = requestID
        self.events = events
        self.text = text
        self.target = target
        self.entry = entry
        self.version = version
        self.through = through
        self.again = again
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case events
        case text
        case target
        case entry
        case version
        case through
        case again
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.events = try c.decodeIfPresent([String].self, forKey: .events)
        self.text = try c.decodeIfPresent(String.self, forKey: .text)
        self.target = try c.decode(PluginDeliverParams.Target.self, forKey: .target)
        self.entry = try c.decodeIfPresent(String.self, forKey: .entry)
        self.version = try c.decodeIfPresent(Int.self, forKey: .version)
        self.through = try c.decodeIfPresent(String.self, forKey: .through)
        self.again = try c.decodeIfPresent(String.self, forKey: .again)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if let v = self.events {
            if v.count < 1 { throw schemaViolation("events must have at least 1 elements", at: c.codingPath + [CodingKeys.events]) }
            for e0 in v {
                if e0.utf16.count < 1 { throw schemaViolation("events elements must have at least 1 characters", at: c.codingPath + [CodingKeys.events]) }
            }
        }
        if let v = self.entry {
            if v.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
        }
        if let v = self.version {
            if v < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
            if v > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        }
        if let v = self.through {
            if v.utf16.count < 1 { throw schemaViolation("through must have at least 1 characters", at: c.codingPath + [CodingKeys.through]) }
        }
        if let v = self.again {
            if v.utf16.count < 1 { throw schemaViolation("again must have at least 1 characters", at: c.codingPath + [CodingKeys.again]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encodeIfPresent(self.events, forKey: .events)
        try c.encodeIfPresent(self.text, forKey: .text)
        try c.encode(self.target, forKey: .target)
        try c.encodeIfPresent(self.entry, forKey: .entry)
        try c.encodeIfPresent(self.version, forKey: .version)
        try c.encodeIfPresent(self.through, forKey: .through)
        try c.encodeIfPresent(self.again, forKey: .again)
    }

    public enum Target: Codable, Hashable, Sendable {
        case session(String)
        case topic(String)
        case newSession(PluginDeliverParams.Target.NewSession)
        case newTopic(PluginDeliverParams.Target.NewTopic)
        /// A `kind` this version does not know, kept verbatim.
        case unknown(JSONValue)

        /// The `kind` of this value.
        public var kind: String {
            switch self {
            case .session: return "session"
            case .topic: return "topic"
            case .newSession: return "new_session"
            case .newTopic: return "new_topic"
            case .unknown(let value): return value["kind"]?.stringValue ?? ""
            }
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: AnyCodingKey.self)
            let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
            if let known = try Target(tag: tag, c, decoder) {
                self = known
            } else {
                self = .unknown(try JSONValue(from: decoder))
            }
        }

        private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
            switch tag {
            case "session":
                let value = try c.decode(String.self, forKey: AnyCodingKey("session"))
                if value.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [AnyCodingKey("session")]) }
                self = .session(value)
            case "topic":
                let value = try c.decode(String.self, forKey: AnyCodingKey("topic"))
                if value.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [AnyCodingKey("topic")]) }
                self = .topic(value)
            case "new_session":
                self = .newSession(try PluginDeliverParams.Target.NewSession(from: decoder))
            case "new_topic":
                self = .newTopic(try PluginDeliverParams.Target.NewTopic(from: decoder))
            default:
                return nil
            }
        }

        public func encode(to encoder: any Encoder) throws {
            switch self {
            case .session(let value):
                var c = encoder.container(keyedBy: AnyCodingKey.self)
                try c.encode("session", forKey: AnyCodingKey("kind"))
                try c.encode(value, forKey: AnyCodingKey("session"))
            case .topic(let value):
                var c = encoder.container(keyedBy: AnyCodingKey.self)
                try c.encode("topic", forKey: AnyCodingKey("kind"))
                try c.encode(value, forKey: AnyCodingKey("topic"))
            case .newSession(let value):
                try value.encode(to: encoder)
            case .newTopic(let value):
                try value.encode(to: encoder)
            case .unknown(let value):
                try value.encode(to: encoder)
            }
        }

        public struct NewSession: Codable, Hashable, Sendable {
            public var device: String
            /// A name unique among active sessions in the domain.
            public var name: String?
            /// Display title set at creation. Agent titles cannot replace it.
            public var title: String?
            /// ABP agent id.
            public var agent: String
            public var place: Place
            /// Working directory relative to the workspace.
            public var subdir: String?
            /// Launch settings by ABP `bridge.lifecycle@1` parameter name (model, permission mode,
            /// …).
            public var config: [String: String]?
            public var service: String?

            public init(
                device: String,
                name: String? = nil,
                title: String? = nil,
                agent: String,
                place: Place,
                subdir: String? = nil,
                config: [String: String]? = nil,
                service: String? = nil
            ) {
                self.device = device
                self.name = name
                self.title = title
                self.agent = agent
                self.place = place
                self.subdir = subdir
                self.config = config
                self.service = service
            }

            private enum CodingKeys: String, CodingKey {
                case device
                case name
                case title
                case agent
                case place
                case subdir
                case config
                case service
                case _tag = "kind"
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.device = try c.decode(String.self, forKey: .device)
                self.name = try c.decodeIfPresent(String.self, forKey: .name)
                self.title = try c.decodeIfPresent(String.self, forKey: .title)
                self.agent = try c.decode(String.self, forKey: .agent)
                self.place = try c.decode(Place.self, forKey: .place)
                self.subdir = try c.decodeIfPresent(String.self, forKey: .subdir)
                self.config = try c.decodeIfPresent([String: String].self, forKey: .config)
                self.service = try c.decodeIfPresent(String.self, forKey: .service)
                if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
                if let v = self.title {
                    if v.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
                }
                if let v = self.service {
                    if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
                }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode("new_session", forKey: ._tag)
                try c.encode(self.device, forKey: .device)
                try c.encodeIfPresent(self.name, forKey: .name)
                try c.encodeIfPresent(self.title, forKey: .title)
                try c.encode(self.agent, forKey: .agent)
                try c.encode(self.place, forKey: .place)
                try c.encodeIfPresent(self.subdir, forKey: .subdir)
                try c.encodeIfPresent(self.config, forKey: .config)
                try c.encodeIfPresent(self.service, forKey: .service)
            }
        }

        public struct NewTopic: Codable, Hashable, Sendable {
            public var device: String
            /// A name unique among active sessions in the domain.
            public var name: String?
            /// Display title set at creation. Agent titles cannot replace it.
            public var title: String?
            /// ABP agent id.
            public var agent: String
            public var place: Place?
            /// Working directory relative to the workspace.
            public var subdir: String?
            /// Launch settings by ABP `bridge.lifecycle@1` parameter name (model, permission mode,
            /// …).
            public var config: [String: String]?
            public var service: String?
            public var topicName: TopicName?
            public var repos: [TopicRepoInput]?

            public init(
                device: String,
                name: String? = nil,
                title: String? = nil,
                agent: String,
                place: Place? = nil,
                subdir: String? = nil,
                config: [String: String]? = nil,
                service: String? = nil,
                topicName: TopicName? = nil,
                repos: [TopicRepoInput]? = nil
            ) {
                self.device = device
                self.name = name
                self.title = title
                self.agent = agent
                self.place = place
                self.subdir = subdir
                self.config = config
                self.service = service
                self.topicName = topicName
                self.repos = repos
            }

            private enum CodingKeys: String, CodingKey {
                case device
                case name
                case title
                case agent
                case place
                case subdir
                case config
                case service
                case topicName = "topic_name"
                case repos
                case _tag = "kind"
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.device = try c.decode(String.self, forKey: .device)
                self.name = try c.decodeIfPresent(String.self, forKey: .name)
                self.title = try c.decodeIfPresent(String.self, forKey: .title)
                self.agent = try c.decode(String.self, forKey: .agent)
                self.place = try c.decodeIfPresent(Place.self, forKey: .place)
                self.subdir = try c.decodeIfPresent(String.self, forKey: .subdir)
                self.config = try c.decodeIfPresent([String: String].self, forKey: .config)
                self.service = try c.decodeIfPresent(String.self, forKey: .service)
                self.topicName = try c.decodeIfPresent(TopicName.self, forKey: .topicName)
                self.repos = try c.decodeIfPresent([TopicRepoInput].self, forKey: .repos)
                if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
                if let v = self.title {
                    if v.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
                }
                if let v = self.service {
                    if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
                }
                if let v = self.repos {
                    if v.count > 200 { throw schemaViolation("repos must have at most 200 elements", at: c.codingPath + [CodingKeys.repos]) }
                }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode("new_topic", forKey: ._tag)
                try c.encode(self.device, forKey: .device)
                try c.encodeIfPresent(self.name, forKey: .name)
                try c.encodeIfPresent(self.title, forKey: .title)
                try c.encode(self.agent, forKey: .agent)
                try c.encodeIfPresent(self.place, forKey: .place)
                try c.encodeIfPresent(self.subdir, forKey: .subdir)
                try c.encodeIfPresent(self.config, forKey: .config)
                try c.encodeIfPresent(self.service, forKey: .service)
                try c.encodeIfPresent(self.topicName, forKey: .topicName)
                try c.encodeIfPresent(self.repos, forKey: .repos)
            }
        }
    }
}

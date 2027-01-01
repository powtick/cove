// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One matter that waits for the person.
public struct InboxEntry: Codable, Hashable, Sendable {
    public var id: String
    /// What it is about: a request, something that failed, or work that ended. Open enum: unknown
    /// values must be accepted and kept. Values starting with `_` are reserved for extensions.
    public var kind: InboxEntry.Kind
    /// `open`, put off for `later`, or ticked off (`done`: only in the answer that says so, the
    /// list leaves it out). Open enum: unknown values must be accepted and kept. Values starting
    /// with `_` are reserved for extensions.
    public var state: InboxEntry.State
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int
    /// The session it is about; absent for a run that has none.
    public var session: String?
    /// The scheduled task whose run it is about.
    public var task: String?
    /// The topic its session is in.
    public var topic: String?
    /// The interaction, turn, message or run it is about; with `occurrence`, as in a notification.
    public var request: String
    public var occurrence: String
    public var plugin: String?
    public var pluginAccount: String?
    public var pluginName: String?
    public var pluginIcon: String?
    /// The latest event in this group, identified by request.
    public var event: InboxEntry.EventEntry?
    /// Of a request: the kind of card.
    public var interactionKind: String?
    /// The agent stands still until it is answered, so it cannot be ticked off.
    public var waits: Bool
    public var background: InboxEntry.Background?
    /// Why a run failed (`TaskRun.reason`).
    public var reason: String?
    /// The question, what a permission is asked for, the first sentence of the reply, or what went
    /// wrong, as written.
    public var preview: String?
    /// The session's title, or the task's name.
    public var title: String
    /// The name of the device it is on.
    public var device: String?
    /// The agent's id.
    public var agent: String?
    /// When it happened; the list is in this order, newest first.
    public var at: Timestamp
    /// The person has looked at it since.
    public var seen: Bool

    public init(
        id: String,
        kind: InboxEntry.Kind,
        state: InboxEntry.State,
        version: Int,
        session: String? = nil,
        task: String? = nil,
        topic: String? = nil,
        request: String,
        occurrence: String,
        plugin: String? = nil,
        pluginAccount: String? = nil,
        pluginName: String? = nil,
        pluginIcon: String? = nil,
        event: InboxEntry.EventEntry? = nil,
        interactionKind: String? = nil,
        waits: Bool,
        background: InboxEntry.Background? = nil,
        reason: String? = nil,
        preview: String? = nil,
        title: String,
        device: String? = nil,
        agent: String? = nil,
        at: Timestamp,
        seen: Bool
    ) {
        self.id = id
        self.kind = kind
        self.state = state
        self.version = version
        self.session = session
        self.task = task
        self.topic = topic
        self.request = request
        self.occurrence = occurrence
        self.plugin = plugin
        self.pluginAccount = pluginAccount
        self.pluginName = pluginName
        self.pluginIcon = pluginIcon
        self.event = event
        self.interactionKind = interactionKind
        self.waits = waits
        self.background = background
        self.reason = reason
        self.preview = preview
        self.title = title
        self.device = device
        self.agent = agent
        self.at = at
        self.seen = seen
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case kind
        case state
        case version
        case session
        case task
        case topic
        case request
        case occurrence
        case plugin
        case pluginAccount = "plugin_account"
        case pluginName = "plugin_name"
        case pluginIcon = "plugin_icon"
        case event
        case interactionKind = "interaction_kind"
        case waits
        case background
        case reason
        case preview
        case title
        case device
        case agent
        case at
        case seen
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.kind = try c.decode(InboxEntry.Kind.self, forKey: .kind)
        self.state = try c.decode(InboxEntry.State.self, forKey: .state)
        self.version = try c.decode(Int.self, forKey: .version)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.task = try c.decodeIfPresent(String.self, forKey: .task)
        self.topic = try c.decodeIfPresent(String.self, forKey: .topic)
        self.request = try c.decode(String.self, forKey: .request)
        self.occurrence = try c.decode(String.self, forKey: .occurrence)
        self.plugin = try c.decodeIfPresent(String.self, forKey: .plugin)
        self.pluginAccount = try c.decodeIfPresent(String.self, forKey: .pluginAccount)
        self.pluginName = try c.decodeIfPresent(String.self, forKey: .pluginName)
        self.pluginIcon = try c.decodeIfPresent(String.self, forKey: .pluginIcon)
        self.event = try c.decodeIfPresent(InboxEntry.EventEntry.self, forKey: .event)
        self.interactionKind = try c.decodeIfPresent(String.self, forKey: .interactionKind)
        self.waits = try c.decode(Bool.self, forKey: .waits)
        self.background = try c.decodeIfPresent(InboxEntry.Background.self, forKey: .background)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.preview = try c.decodeIfPresent(String.self, forKey: .preview)
        self.title = try c.decode(String.self, forKey: .title)
        self.device = try c.decodeIfPresent(String.self, forKey: .device)
        self.agent = try c.decodeIfPresent(String.self, forKey: .agent)
        self.at = try c.decode(Timestamp.self, forKey: .at)
        self.seen = try c.decode(Bool.self, forKey: .seen)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
        if let v = self.task {
            if v.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        }
        if let v = self.topic {
            if v.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
        }
        if let v = self.plugin {
            if v.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.state, forKey: .state)
        try c.encode(self.version, forKey: .version)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.task, forKey: .task)
        try c.encodeIfPresent(self.topic, forKey: .topic)
        try c.encode(self.request, forKey: .request)
        try c.encode(self.occurrence, forKey: .occurrence)
        try c.encodeIfPresent(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.pluginAccount, forKey: .pluginAccount)
        try c.encodeIfPresent(self.pluginName, forKey: .pluginName)
        try c.encodeIfPresent(self.pluginIcon, forKey: .pluginIcon)
        try c.encodeIfPresent(self.event, forKey: .event)
        try c.encodeIfPresent(self.interactionKind, forKey: .interactionKind)
        try c.encode(self.waits, forKey: .waits)
        try c.encodeIfPresent(self.background, forKey: .background)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.preview, forKey: .preview)
        try c.encode(self.title, forKey: .title)
        try c.encodeIfPresent(self.device, forKey: .device)
        try c.encodeIfPresent(self.agent, forKey: .agent)
        try c.encode(self.at, forKey: .at)
        try c.encode(self.seen, forKey: .seen)
    }

    /// What it is about: a request, something that failed, or work that ended. Open enum: unknown
    /// values must be accepted and kept. Values starting with `_` are reserved for extensions.
    public struct Kind: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
        public var rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public init(stringLiteral value: String) {
            self.rawValue = value
        }

        public init(from decoder: any Decoder) throws {
            self.rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(rawValue)
        }

        public var description: String { rawValue }

        /// `pending`
        public static let pending = Kind(rawValue: "pending")
        /// `error`
        public static let error = Kind(rawValue: "error")
        /// `done`
        public static let done = Kind(rawValue: "done")

        /// The values this version knows.
        public static let knownValues: [Kind] = [.pending, .error, .done]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// `open`, put off for `later`, or ticked off (`done`: only in the answer that says so, the
    /// list leaves it out). Open enum: unknown values must be accepted and kept. Values starting
    /// with `_` are reserved for extensions.
    public struct State: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
        public var rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public init(stringLiteral value: String) {
            self.rawValue = value
        }

        public init(from decoder: any Decoder) throws {
            self.rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(rawValue)
        }

        public var description: String { rawValue }

        /// `open`
        public static let `open` = State(rawValue: "open")
        /// `later`
        public static let later = State(rawValue: "later")
        /// `done`
        public static let done = State(rawValue: "done")

        /// The values this version knows.
        public static let knownValues: [State] = [.open, .later, .done]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// The latest event in this group, identified by request.
    public struct EventEntry: Codable, Hashable, Sendable {
        public var type: String
        public var actor: String?
        public var source: String?
        public var test: Bool
        public var count: Int

        public init(type: String, actor: String? = nil, source: String? = nil, test: Bool, count: Int) {
            self.type = type
            self.actor = actor
            self.source = source
            self.test = test
            self.count = count
        }

        private enum CodingKeys: String, CodingKey {
            case type
            case actor
            case source
            case test
            case count
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.type = try c.decode(String.self, forKey: .type)
            self.actor = try c.decodeIfPresent(String.self, forKey: .actor)
            self.source = try c.decodeIfPresent(String.self, forKey: .source)
            self.test = try c.decode(Bool.self, forKey: .test)
            self.count = try c.decode(Int.self, forKey: .count)
            if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
            if self.count <= 0 { throw schemaViolation("count must be more than 0", at: c.codingPath + [CodingKeys.count]) }
            if self.count > 9007199254740991 { throw schemaViolation("count must be at most 9007199254740991", at: c.codingPath + [CodingKeys.count]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.type, forKey: .type)
            try c.encodeIfPresent(self.actor, forKey: .actor)
            try c.encodeIfPresent(self.source, forKey: .source)
            try c.encode(self.test, forKey: .test)
            try c.encode(self.count, forKey: .count)
        }
    }

    public struct Background: Codable, Hashable, Sendable {
        /// ID of the failed item or the sub-agent asking for input.
        public var task: String
        /// ABP background kind, including subagent.
        public var kind: String
        /// Outermost agent to open, including the target itself for a direct sub-agent.
        public var rootAgent: String?

        public init(task: String, kind: String, rootAgent: String? = nil) {
            self.task = task
            self.kind = kind
            self.rootAgent = rootAgent
        }

        private enum CodingKeys: String, CodingKey {
            case task
            case kind
            case rootAgent = "root_agent"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.task = try c.decode(String.self, forKey: .task)
            self.kind = try c.decode(String.self, forKey: .kind)
            self.rootAgent = try c.decodeIfPresent(String.self, forKey: .rootAgent)
            if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
            if self.kind.utf16.count < 1 { throw schemaViolation("kind must have at least 1 characters", at: c.codingPath + [CodingKeys.kind]) }
            if let v = self.rootAgent {
                if v.utf16.count < 1 { throw schemaViolation("root_agent must have at least 1 characters", at: c.codingPath + [CodingKeys.rootAgent]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.task, forKey: .task)
            try c.encode(self.kind, forKey: .kind)
            try c.encodeIfPresent(self.rootAgent, forKey: .rootAgent)
        }
    }
}

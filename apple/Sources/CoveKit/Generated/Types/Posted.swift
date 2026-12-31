// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A notification the desktop shows; the domain is the stream's own.
public struct Posted: Codable, Hashable, Sendable {
    public var id: String
    /// What happened; the text is localized by kind. Open enum: unknown values must be accepted and
    /// kept. Values starting with `_` are reserved for extensions.
    public var kind: Posted.Kind
    public var session: String
    /// The session agent id.
    public var agent: String?
    /// The kind of the pending interaction.
    public var interactionKind: InteractionKind?
    public var background: Posted.Background?
    /// A scheduled task's run that no session event tells about: a command that ended, or a launch
    /// that failed. `session` is the run's session, or the task when it has none.
    public var task: Posted.Task?
    /// Plugin name and event type or count. Open the inbox when there is no single entry.
    public var event: Posted.EventPosted?
    /// The session's title, or the scheduled task's name.
    public var title: String
    /// The device's name.
    public var device: String
    /// Short preview of the request, reply or error. For a dialog, only the screen title is shown.
    public var preview: String?
    /// Silently replace this local notification.
    public var previousID: String?
    /// The request identifier used to compute id. A delivery failure uses a digest of the input ID.
    public var request: String?
    /// With `occurrence`, the card to open in the session.
    public var interaction: String?
    /// The showing of the interaction to locate, even after it was resolved.
    public var occurrence: String?
    public var sound: Bool

    public init(
        id: String,
        kind: Posted.Kind,
        session: String,
        agent: String? = nil,
        interactionKind: InteractionKind? = nil,
        background: Posted.Background? = nil,
        task: Posted.Task? = nil,
        event: Posted.EventPosted? = nil,
        title: String,
        device: String,
        preview: String? = nil,
        previousID: String? = nil,
        request: String? = nil,
        interaction: String? = nil,
        occurrence: String? = nil,
        sound: Bool
    ) {
        self.id = id
        self.kind = kind
        self.session = session
        self.agent = agent
        self.interactionKind = interactionKind
        self.background = background
        self.task = task
        self.event = event
        self.title = title
        self.device = device
        self.preview = preview
        self.previousID = previousID
        self.request = request
        self.interaction = interaction
        self.occurrence = occurrence
        self.sound = sound
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case kind
        case session
        case agent
        case interactionKind = "interaction_kind"
        case background
        case task
        case event
        case title
        case device
        case preview
        case previousID = "previous_id"
        case request
        case interaction
        case occurrence
        case sound
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.kind = try c.decode(Posted.Kind.self, forKey: .kind)
        self.session = try c.decode(String.self, forKey: .session)
        self.agent = try c.decodeIfPresent(String.self, forKey: .agent)
        self.interactionKind = try c.decodeIfPresent(InteractionKind.self, forKey: .interactionKind)
        self.background = try c.decodeIfPresent(Posted.Background.self, forKey: .background)
        self.task = try c.decodeIfPresent(Posted.Task.self, forKey: .task)
        self.event = try c.decodeIfPresent(Posted.EventPosted.self, forKey: .event)
        self.title = try c.decode(String.self, forKey: .title)
        self.device = try c.decode(String.self, forKey: .device)
        self.preview = try c.decodeIfPresent(String.self, forKey: .preview)
        self.previousID = try c.decodeIfPresent(String.self, forKey: .previousID)
        self.request = try c.decodeIfPresent(String.self, forKey: .request)
        self.interaction = try c.decodeIfPresent(String.self, forKey: .interaction)
        self.occurrence = try c.decodeIfPresent(String.self, forKey: .occurrence)
        self.sound = try c.decode(Bool.self, forKey: .sound)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if let v = self.agent {
            if v.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
        }
        if let v = self.preview {
            if v.utf16.count > 140 { throw schemaViolation("preview must have at most 140 characters", at: c.codingPath + [CodingKeys.preview]) }
        }
        if let v = self.previousID {
            if v.utf16.count < 1 { throw schemaViolation("previous_id must have at least 1 characters", at: c.codingPath + [CodingKeys.previousID]) }
        }
        if let v = self.request {
            if v.utf16.count < 1 { throw schemaViolation("request must have at least 1 characters", at: c.codingPath + [CodingKeys.request]) }
        }
        if let v = self.interaction {
            if v.utf16.count < 1 { throw schemaViolation("interaction must have at least 1 characters", at: c.codingPath + [CodingKeys.interaction]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.agent, forKey: .agent)
        try c.encodeIfPresent(self.interactionKind, forKey: .interactionKind)
        try c.encodeIfPresent(self.background, forKey: .background)
        try c.encodeIfPresent(self.task, forKey: .task)
        try c.encodeIfPresent(self.event, forKey: .event)
        try c.encode(self.title, forKey: .title)
        try c.encode(self.device, forKey: .device)
        try c.encodeIfPresent(self.preview, forKey: .preview)
        try c.encodeIfPresent(self.previousID, forKey: .previousID)
        try c.encodeIfPresent(self.request, forKey: .request)
        try c.encodeIfPresent(self.interaction, forKey: .interaction)
        try c.encodeIfPresent(self.occurrence, forKey: .occurrence)
        try c.encode(self.sound, forKey: .sound)
    }

    /// What happened; the text is localized by kind. Open enum: unknown values must be accepted and
    /// kept. Values starting with `_` are reserved for extensions.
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
        /// `done`
        public static let done = Kind(rawValue: "done")
        /// `error`
        public static let error = Kind(rawValue: "error")

        /// The values this version knows.
        public static let knownValues: [Kind] = [.pending, .done, .error]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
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

    /// A scheduled task's run that no session event tells about: a command that ended, or a launch
    /// that failed. `session` is the run's session, or the task when it has none.
    public struct Task: Codable, Hashable, Sendable {
        public var id: String
        /// Why the run failed, a `TaskRun.reason`.
        public var reason: String?

        public init(id: String, reason: String? = nil) {
            self.id = id
            self.reason = reason
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case reason
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encodeIfPresent(self.reason, forKey: .reason)
        }
    }

    /// Plugin name and event type or count. Open the inbox when there is no single entry.
    public struct EventPosted: Codable, Hashable, Sendable {
        public var plugin: String
        public var count: Int
        public var entry: String?
        public var type: String?

        public init(plugin: String, count: Int, entry: String? = nil, type: String? = nil) {
            self.plugin = plugin
            self.count = count
            self.entry = entry
            self.type = type
        }

        private enum CodingKeys: String, CodingKey {
            case plugin
            case count
            case entry
            case type
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.plugin = try c.decode(String.self, forKey: .plugin)
            self.count = try c.decode(Int.self, forKey: .count)
            self.entry = try c.decodeIfPresent(String.self, forKey: .entry)
            self.type = try c.decodeIfPresent(String.self, forKey: .type)
            if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
            if self.count <= 0 { throw schemaViolation("count must be more than 0", at: c.codingPath + [CodingKeys.count]) }
            if self.count > 9007199254740991 { throw schemaViolation("count must be at most 9007199254740991", at: c.codingPath + [CodingKeys.count]) }
            if let v = self.entry {
                if v.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
            }
            if let v = self.type {
                if v.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.plugin, forKey: .plugin)
            try c.encode(self.count, forKey: .count)
            try c.encodeIfPresent(self.entry, forKey: .entry)
            try c.encodeIfPresent(self.type, forKey: .type)
        }
    }
}

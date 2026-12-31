// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PushBody: Codable, Hashable, Sendable {
    /// Plugin name and event type or count. Open the inbox when there is no single entry.
    public var event: PushBody.EventBody?
    /// The session agent id.
    public var agent: String?
    /// The kind of the pending interaction.
    public var interactionKind: InteractionKind?
    public var background: PushBody.Background?
    /// A scheduled task's run that no session event tells about: a command that ended, or a launch
    /// that failed. `session` is the run's session, or the task when it has none.
    public var task: PushBody.Task?
    public var title: String
    public var device: String
    public var preview: String?

    public init(
        event: PushBody.EventBody? = nil,
        agent: String? = nil,
        interactionKind: InteractionKind? = nil,
        background: PushBody.Background? = nil,
        task: PushBody.Task? = nil,
        title: String,
        device: String,
        preview: String? = nil
    ) {
        self.event = event
        self.agent = agent
        self.interactionKind = interactionKind
        self.background = background
        self.task = task
        self.title = title
        self.device = device
        self.preview = preview
    }

    private enum CodingKeys: String, CodingKey {
        case event
        case agent
        case interactionKind = "interaction_kind"
        case background
        case task
        case title
        case device
        case preview
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.event = try c.decodeIfPresent(PushBody.EventBody.self, forKey: .event)
        self.agent = try c.decodeIfPresent(String.self, forKey: .agent)
        self.interactionKind = try c.decodeIfPresent(InteractionKind.self, forKey: .interactionKind)
        self.background = try c.decodeIfPresent(PushBody.Background.self, forKey: .background)
        self.task = try c.decodeIfPresent(PushBody.Task.self, forKey: .task)
        self.title = try c.decode(String.self, forKey: .title)
        self.device = try c.decode(String.self, forKey: .device)
        self.preview = try c.decodeIfPresent(String.self, forKey: .preview)
        if let v = self.agent {
            if v.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.event, forKey: .event)
        try c.encodeIfPresent(self.agent, forKey: .agent)
        try c.encodeIfPresent(self.interactionKind, forKey: .interactionKind)
        try c.encodeIfPresent(self.background, forKey: .background)
        try c.encodeIfPresent(self.task, forKey: .task)
        try c.encode(self.title, forKey: .title)
        try c.encode(self.device, forKey: .device)
        try c.encodeIfPresent(self.preview, forKey: .preview)
    }

    /// Plugin name and event type or count. Open the inbox when there is no single entry.
    public struct EventBody: Codable, Hashable, Sendable {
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
}

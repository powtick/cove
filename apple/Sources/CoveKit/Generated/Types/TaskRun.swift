// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One run of a task.
public struct TaskRun: Codable, Hashable, Sendable {
    public var id: String
    public var task: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var plannedAt: Timestamp
    public var event: TaskRun.EventRun?
    /// What started the run. Open enum: unknown values must be accepted and kept. Values starting
    /// with `_` are reserved for extensions.
    public var trigger: TaskRun.Trigger
    /// Where the run is: `queued` until an earlier one has finished, `stopped` when the user
    /// interrupted it, `skipped` when it never started. Open enum: unknown values must be accepted
    /// and kept. Values starting with `_` are reserved for extensions.
    public var state: TaskRun.State
    /// Why it failed, stopped or was skipped: `topic_gone`, `event_limit`, `event_expired`,
    /// `plugin_gone`, `hub_offline`, `still_running`, `hub_restarted`, `cancelled`, `interrupted`,
    /// `host_unreachable`, `device_removed`, `node_outdated`, `workspace_gone`, `service_removed`,
    /// `agent_unavailable`, `launch_failed`, `session_closed`, `session_error`, `command_failed`,
    /// or the name of the error the launch met.
    public var reason: String?
    /// The session it opened or wrote to.
    public var session: String?
    /// The first sentence of the agent's answer, a command's last line, or what went wrong.
    public var summary: String?
    /// What a terminal command exited with.
    public var exitCode: Int?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var startedAt: Timestamp?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var finishedAt: Timestamp?

    public init(
        id: String,
        task: String,
        plannedAt: Timestamp,
        event: TaskRun.EventRun? = nil,
        trigger: TaskRun.Trigger,
        state: TaskRun.State,
        reason: String? = nil,
        session: String? = nil,
        summary: String? = nil,
        exitCode: Int? = nil,
        startedAt: Timestamp? = nil,
        finishedAt: Timestamp? = nil
    ) {
        self.id = id
        self.task = task
        self.plannedAt = plannedAt
        self.event = event
        self.trigger = trigger
        self.state = state
        self.reason = reason
        self.session = session
        self.summary = summary
        self.exitCode = exitCode
        self.startedAt = startedAt
        self.finishedAt = finishedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case task
        case plannedAt = "planned_at"
        case event
        case trigger
        case state
        case reason
        case session
        case summary
        case exitCode = "exit_code"
        case startedAt = "started_at"
        case finishedAt = "finished_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.task = try c.decode(String.self, forKey: .task)
        self.plannedAt = try c.decode(Timestamp.self, forKey: .plannedAt)
        self.event = try c.decodeIfPresent(TaskRun.EventRun.self, forKey: .event)
        self.trigger = try c.decode(TaskRun.Trigger.self, forKey: .trigger)
        self.state = try c.decode(TaskRun.State.self, forKey: .state)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.summary = try c.decodeIfPresent(String.self, forKey: .summary)
        self.exitCode = try c.decodeIfPresent(Int.self, forKey: .exitCode)
        self.startedAt = try c.decodeIfPresent(Timestamp.self, forKey: .startedAt)
        self.finishedAt = try c.decodeIfPresent(Timestamp.self, forKey: .finishedAt)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
        if let v = self.exitCode {
            if v < -9007199254740991 { throw schemaViolation("exit_code must be at least -9007199254740991", at: c.codingPath + [CodingKeys.exitCode]) }
            if v > 9007199254740991 { throw schemaViolation("exit_code must be at most 9007199254740991", at: c.codingPath + [CodingKeys.exitCode]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.task, forKey: .task)
        try c.encode(self.plannedAt, forKey: .plannedAt)
        try c.encodeIfPresent(self.event, forKey: .event)
        try c.encode(self.trigger, forKey: .trigger)
        try c.encode(self.state, forKey: .state)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.summary, forKey: .summary)
        try c.encodeIfPresent(self.exitCode, forKey: .exitCode)
        try c.encodeIfPresent(self.startedAt, forKey: .startedAt)
        try c.encodeIfPresent(self.finishedAt, forKey: .finishedAt)
    }

    public struct EventRun: Codable, Hashable, Sendable {
        public var title: String
        public var id: String
        public var count: Int

        public init(title: String, id: String, count: Int) {
            self.title = title
            self.id = id
            self.count = count
        }

        private enum CodingKeys: String, CodingKey {
            case title
            case id
            case count
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.title = try c.decode(String.self, forKey: .title)
            self.id = try c.decode(String.self, forKey: .id)
            self.count = try c.decode(Int.self, forKey: .count)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
            if self.count <= 0 { throw schemaViolation("count must be more than 0", at: c.codingPath + [CodingKeys.count]) }
            if self.count > 9007199254740991 { throw schemaViolation("count must be at most 9007199254740991", at: c.codingPath + [CodingKeys.count]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.title, forKey: .title)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.count, forKey: .count)
        }
    }

    /// What started the run. Open enum: unknown values must be accepted and kept. Values starting
    /// with `_` are reserved for extensions.
    public struct Trigger: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `schedule`
        public static let schedule = Trigger(rawValue: "schedule")
        /// `manual`
        public static let manual = Trigger(rawValue: "manual")
        /// `event`
        public static let event = Trigger(rawValue: "event")

        /// The values this version knows.
        public static let knownValues: [Trigger] = [.schedule, .manual, .event]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// Where the run is: `queued` until an earlier one has finished, `stopped` when the user
    /// interrupted it, `skipped` when it never started. Open enum: unknown values must be accepted
    /// and kept. Values starting with `_` are reserved for extensions.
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

        /// `queued`
        public static let queued = State(rawValue: "queued")
        /// `running`
        public static let running = State(rawValue: "running")
        /// `ok`
        public static let ok = State(rawValue: "ok")
        /// `failed`
        public static let failed = State(rawValue: "failed")
        /// `stopped`
        public static let stopped = State(rawValue: "stopped")
        /// `skipped`
        public static let skipped = State(rawValue: "skipped")

        /// The values this version knows.
        public static let knownValues: [State] = [.queued, .running, .ok, .failed, .stopped, .skipped]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

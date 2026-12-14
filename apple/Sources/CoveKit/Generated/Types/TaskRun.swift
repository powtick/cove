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
    /// What started the run. Open enum: unknown values must be accepted and kept. Values starting
    /// with `_` are reserved for extensions.
    public var trigger: TaskRun.Trigger
    /// Where the run is. Open enum: unknown values must be accepted and kept. Values starting with
    /// `_` are reserved for extensions.
    public var state: TaskRun.State
    /// Why it failed or was skipped (`previous_running`, `host_unreachable`, `hub_offline`, …).
    public var reason: String?
    public var session: String?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var startedAt: Timestamp?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var finishedAt: Timestamp?

    public init(
        id: String,
        task: String,
        plannedAt: Timestamp,
        trigger: TaskRun.Trigger,
        state: TaskRun.State,
        reason: String? = nil,
        session: String? = nil,
        startedAt: Timestamp? = nil,
        finishedAt: Timestamp? = nil
    ) {
        self.id = id
        self.task = task
        self.plannedAt = plannedAt
        self.trigger = trigger
        self.state = state
        self.reason = reason
        self.session = session
        self.startedAt = startedAt
        self.finishedAt = finishedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case task
        case plannedAt = "planned_at"
        case trigger
        case state
        case reason
        case session
        case startedAt = "started_at"
        case finishedAt = "finished_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.task = try c.decode(String.self, forKey: .task)
        self.plannedAt = try c.decode(Timestamp.self, forKey: .plannedAt)
        self.trigger = try c.decode(TaskRun.Trigger.self, forKey: .trigger)
        self.state = try c.decode(TaskRun.State.self, forKey: .state)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.startedAt = try c.decodeIfPresent(Timestamp.self, forKey: .startedAt)
        self.finishedAt = try c.decodeIfPresent(Timestamp.self, forKey: .finishedAt)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.task, forKey: .task)
        try c.encode(self.plannedAt, forKey: .plannedAt)
        try c.encode(self.trigger, forKey: .trigger)
        try c.encode(self.state, forKey: .state)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.startedAt, forKey: .startedAt)
        try c.encodeIfPresent(self.finishedAt, forKey: .finishedAt)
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

        /// The values this version knows.
        public static let knownValues: [Trigger] = [.schedule, .manual]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// Where the run is. Open enum: unknown values must be accepted and kept. Values starting with
    /// `_` are reserved for extensions.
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

        /// `running`
        public static let running = State(rawValue: "running")
        /// `ok`
        public static let ok = State(rawValue: "ok")
        /// `failed`
        public static let failed = State(rawValue: "failed")
        /// `skipped`
        public static let skipped = State(rawValue: "skipped")

        /// The values this version knows.
        public static let knownValues: [State] = [.running, .ok, .failed, .skipped]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

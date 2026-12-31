// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A scheduled task (`Task` in the docs).
public struct CoveTask: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var triggers: [TaskTrigger]
    public var paused: Bool
    /// Why it is paused. Open enum: unknown values must be accepted and kept. Values starting with
    /// `_` are reserved for extensions.
    public var pausedReason: CoveTask.PausedReason?
    public var action: TaskAction
    /// Runs that may go on at the same time. With 1, a run waits for the previous one.
    public var maxRunning: Int
    /// What becomes of a due time while `max_running` runs go on. Absent: `queue`. Open enum:
    /// unknown values must be accepted and kept. Values starting with `_` are reserved for
    /// extensions.
    public var whenFull: CoveTask.WhenFull?
    /// The hub closes the session a run opened once the run succeeded, its background work is over
    /// and the user did not write in it. Only for a task that opens sessions with an agent: a
    /// terminal ends with its command.
    public var closeSession: Bool?
    /// Every run works in one session: the first opens it, later ones write to it, and resume it
    /// when it is archived. One that cannot be resumed is replaced by a new one, as after a change
    /// of what the session is started with. Needs `max_running` 1.
    public var sameSession: Bool?
    /// A run that went well is told: a notification, and an entry in the inbox. A run that failed
    /// always is. Absent: on.
    public var report: Bool?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var createdAt: Timestamp
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var updatedAt: Timestamp
    public var createdBy: CoveActor
    public var updatedBy: CoveActor
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var nextAt: Timestamp?
    /// The latest run that started.
    public var lastRun: TaskRun?
    /// The latest runs, newest first, without the queued ones.
    public var recentRuns: [TaskRun]
    /// Runs waiting for an earlier one to finish.
    public var queued: Int
    /// The latest run that ended failed, and nobody looked at it yet.
    public var unseenFailure: Bool
    public var version: Int

    public init(
        id: String,
        name: String,
        triggers: [TaskTrigger],
        paused: Bool,
        pausedReason: CoveTask.PausedReason? = nil,
        action: TaskAction,
        maxRunning: Int,
        whenFull: CoveTask.WhenFull? = nil,
        closeSession: Bool? = nil,
        sameSession: Bool? = nil,
        report: Bool? = nil,
        createdAt: Timestamp,
        updatedAt: Timestamp,
        createdBy: CoveActor,
        updatedBy: CoveActor,
        nextAt: Timestamp? = nil,
        lastRun: TaskRun? = nil,
        recentRuns: [TaskRun],
        queued: Int,
        unseenFailure: Bool,
        version: Int
    ) {
        self.id = id
        self.name = name
        self.triggers = triggers
        self.paused = paused
        self.pausedReason = pausedReason
        self.action = action
        self.maxRunning = maxRunning
        self.whenFull = whenFull
        self.closeSession = closeSession
        self.sameSession = sameSession
        self.report = report
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.createdBy = createdBy
        self.updatedBy = updatedBy
        self.nextAt = nextAt
        self.lastRun = lastRun
        self.recentRuns = recentRuns
        self.queued = queued
        self.unseenFailure = unseenFailure
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case triggers
        case paused
        case pausedReason = "paused_reason"
        case action
        case maxRunning = "max_running"
        case whenFull = "when_full"
        case closeSession = "close_session"
        case sameSession = "same_session"
        case report
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case createdBy = "created_by"
        case updatedBy = "updated_by"
        case nextAt = "next_at"
        case lastRun = "last_run"
        case recentRuns = "recent_runs"
        case queued
        case unseenFailure = "unseen_failure"
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.triggers = try c.decode([TaskTrigger].self, forKey: .triggers)
        self.paused = try c.decode(Bool.self, forKey: .paused)
        self.pausedReason = try c.decodeIfPresent(CoveTask.PausedReason.self, forKey: .pausedReason)
        self.action = try c.decode(TaskAction.self, forKey: .action)
        self.maxRunning = try c.decode(Int.self, forKey: .maxRunning)
        self.whenFull = try c.decodeIfPresent(CoveTask.WhenFull.self, forKey: .whenFull)
        self.closeSession = try c.decodeIfPresent(Bool.self, forKey: .closeSession)
        self.sameSession = try c.decodeIfPresent(Bool.self, forKey: .sameSession)
        self.report = try c.decodeIfPresent(Bool.self, forKey: .report)
        self.createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        self.updatedAt = try c.decode(Timestamp.self, forKey: .updatedAt)
        self.createdBy = try c.decode(CoveActor.self, forKey: .createdBy)
        self.updatedBy = try c.decode(CoveActor.self, forKey: .updatedBy)
        self.nextAt = try c.decodeIfPresent(Timestamp.self, forKey: .nextAt)
        self.lastRun = try c.decodeIfPresent(TaskRun.self, forKey: .lastRun)
        self.recentRuns = try c.decode([TaskRun].self, forKey: .recentRuns)
        self.queued = try c.decode(Int.self, forKey: .queued)
        self.unseenFailure = try c.decode(Bool.self, forKey: .unseenFailure)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.maxRunning < 1 { throw schemaViolation("max_running must be at least 1", at: c.codingPath + [CodingKeys.maxRunning]) }
        if self.maxRunning > 10 { throw schemaViolation("max_running must be at most 10", at: c.codingPath + [CodingKeys.maxRunning]) }
        if self.queued < 0 { throw schemaViolation("queued must be at least 0", at: c.codingPath + [CodingKeys.queued]) }
        if self.queued > 9007199254740991 { throw schemaViolation("queued must be at most 9007199254740991", at: c.codingPath + [CodingKeys.queued]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.triggers, forKey: .triggers)
        try c.encode(self.paused, forKey: .paused)
        try c.encodeIfPresent(self.pausedReason, forKey: .pausedReason)
        try c.encode(self.action, forKey: .action)
        try c.encode(self.maxRunning, forKey: .maxRunning)
        try c.encodeIfPresent(self.whenFull, forKey: .whenFull)
        try c.encodeIfPresent(self.closeSession, forKey: .closeSession)
        try c.encodeIfPresent(self.sameSession, forKey: .sameSession)
        try c.encodeIfPresent(self.report, forKey: .report)
        try c.encode(self.createdAt, forKey: .createdAt)
        try c.encode(self.updatedAt, forKey: .updatedAt)
        try c.encode(self.createdBy, forKey: .createdBy)
        try c.encode(self.updatedBy, forKey: .updatedBy)
        try c.encodeIfPresent(self.nextAt, forKey: .nextAt)
        try c.encodeIfPresent(self.lastRun, forKey: .lastRun)
        try c.encode(self.recentRuns, forKey: .recentRuns)
        try c.encode(self.queued, forKey: .queued)
        try c.encode(self.unseenFailure, forKey: .unseenFailure)
        try c.encode(self.version, forKey: .version)
    }

    /// Why it is paused. Open enum: unknown values must be accepted and kept. Values starting with
    /// `_` are reserved for extensions.
    public struct PausedReason: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `user`
        public static let user = PausedReason(rawValue: "user")
        /// `once_done`
        public static let onceDone = PausedReason(rawValue: "once_done")
        /// `restored`
        public static let restored = PausedReason(rawValue: "restored")
        /// `event_limit`
        public static let eventLimit = PausedReason(rawValue: "event_limit")

        /// The values this version knows.
        public static let knownValues: [PausedReason] = [.user, .onceDone, .restored, .eventLimit]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// What becomes of a due time while `max_running` runs go on. Absent: `queue`. Open enum:
    /// unknown values must be accepted and kept. Values starting with `_` are reserved for
    /// extensions.
    public struct WhenFull: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `queue`
        public static let queue = WhenFull(rawValue: "queue")
        /// `skip`
        public static let skip = WhenFull(rawValue: "skip")

        /// The values this version knows.
        public static let knownValues: [WhenFull] = [.queue, .skip]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

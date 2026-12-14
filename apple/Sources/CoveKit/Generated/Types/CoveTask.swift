// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A scheduled task (`Task` in the docs).
public struct CoveTask: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var rule: Rule
    /// IANA time zone.
    public var timezone: String
    public var paused: Bool
    /// Why it is paused. Open enum: unknown values must be accepted and kept. Values starting with
    /// `_` are reserved for extensions.
    public var pausedReason: CoveTask.PausedReason?
    public var action: TaskAction
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var createdAt: Timestamp
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var updatedAt: Timestamp
    public var createdBy: CoveActor
    public var updatedBy: CoveActor
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var nextAt: Timestamp?
    public var lastRun: TaskRun?
    /// The latest failure was not looked at yet.
    public var unseenFailure: Bool
    public var version: Int

    public init(
        id: String,
        name: String,
        rule: Rule,
        timezone: String,
        paused: Bool,
        pausedReason: CoveTask.PausedReason? = nil,
        action: TaskAction,
        createdAt: Timestamp,
        updatedAt: Timestamp,
        createdBy: CoveActor,
        updatedBy: CoveActor,
        nextAt: Timestamp? = nil,
        lastRun: TaskRun? = nil,
        unseenFailure: Bool,
        version: Int
    ) {
        self.id = id
        self.name = name
        self.rule = rule
        self.timezone = timezone
        self.paused = paused
        self.pausedReason = pausedReason
        self.action = action
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.createdBy = createdBy
        self.updatedBy = updatedBy
        self.nextAt = nextAt
        self.lastRun = lastRun
        self.unseenFailure = unseenFailure
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case rule
        case timezone
        case paused
        case pausedReason = "paused_reason"
        case action
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case createdBy = "created_by"
        case updatedBy = "updated_by"
        case nextAt = "next_at"
        case lastRun = "last_run"
        case unseenFailure = "unseen_failure"
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.rule = try c.decode(Rule.self, forKey: .rule)
        self.timezone = try c.decode(String.self, forKey: .timezone)
        self.paused = try c.decode(Bool.self, forKey: .paused)
        self.pausedReason = try c.decodeIfPresent(CoveTask.PausedReason.self, forKey: .pausedReason)
        self.action = try c.decode(TaskAction.self, forKey: .action)
        self.createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        self.updatedAt = try c.decode(Timestamp.self, forKey: .updatedAt)
        self.createdBy = try c.decode(CoveActor.self, forKey: .createdBy)
        self.updatedBy = try c.decode(CoveActor.self, forKey: .updatedBy)
        self.nextAt = try c.decodeIfPresent(Timestamp.self, forKey: .nextAt)
        self.lastRun = try c.decodeIfPresent(TaskRun.self, forKey: .lastRun)
        self.unseenFailure = try c.decode(Bool.self, forKey: .unseenFailure)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.rule, forKey: .rule)
        try c.encode(self.timezone, forKey: .timezone)
        try c.encode(self.paused, forKey: .paused)
        try c.encodeIfPresent(self.pausedReason, forKey: .pausedReason)
        try c.encode(self.action, forKey: .action)
        try c.encode(self.createdAt, forKey: .createdAt)
        try c.encode(self.updatedAt, forKey: .updatedAt)
        try c.encode(self.createdBy, forKey: .createdBy)
        try c.encode(self.updatedBy, forKey: .updatedBy)
        try c.encodeIfPresent(self.nextAt, forKey: .nextAt)
        try c.encodeIfPresent(self.lastRun, forKey: .lastRun)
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

        /// The values this version knows.
        public static let knownValues: [PausedReason] = [.user, .onceDone, .restored]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

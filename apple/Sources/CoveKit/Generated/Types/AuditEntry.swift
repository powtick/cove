// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One entry of the audit log (`cove audit`).
public struct AuditEntry: Codable, Hashable, Sendable {
    public var id: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var at: Timestamp
    public var actor: CoveActor
    /// `_cove/…` or an ABP method.
    public var op: String
    /// ABP method category.
    public var category: String?
    public var session: String?
    /// The device, client, task, … it acted on.
    public var target: String?
    /// How it ended. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
    public var outcome: AuditEntry.Outcome
    /// Error name when it failed.
    public var error: String?
    public var requestID: String?

    public init(
        id: String,
        at: Timestamp,
        actor: CoveActor,
        op: String,
        category: String? = nil,
        session: String? = nil,
        target: String? = nil,
        outcome: AuditEntry.Outcome,
        error: String? = nil,
        requestID: String? = nil
    ) {
        self.id = id
        self.at = at
        self.actor = actor
        self.op = op
        self.category = category
        self.session = session
        self.target = target
        self.outcome = outcome
        self.error = error
        self.requestID = requestID
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case at
        case actor
        case op
        case category
        case session
        case target
        case outcome
        case error
        case requestID = "request_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.at = try c.decode(Timestamp.self, forKey: .at)
        self.actor = try c.decode(CoveActor.self, forKey: .actor)
        self.op = try c.decode(String.self, forKey: .op)
        self.category = try c.decodeIfPresent(String.self, forKey: .category)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.target = try c.decodeIfPresent(String.self, forKey: .target)
        self.outcome = try c.decode(AuditEntry.Outcome.self, forKey: .outcome)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.requestID = try c.decodeIfPresent(String.self, forKey: .requestID)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
        if let v = self.target {
            if v.utf16.count < 1 { throw schemaViolation("target must have at least 1 characters", at: c.codingPath + [CodingKeys.target]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.at, forKey: .at)
        try c.encode(self.actor, forKey: .actor)
        try c.encode(self.op, forKey: .op)
        try c.encodeIfPresent(self.category, forKey: .category)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.target, forKey: .target)
        try c.encode(self.outcome, forKey: .outcome)
        try c.encodeIfPresent(self.error, forKey: .error)
        try c.encodeIfPresent(self.requestID, forKey: .requestID)
    }

    /// How it ended. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
    public struct Outcome: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `ok`
        public static let ok = Outcome(rawValue: "ok")
        /// `error`
        public static let error = Outcome(rawValue: "error")

        /// The values this version knows.
        public static let knownValues: [Outcome] = [.ok, .error]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

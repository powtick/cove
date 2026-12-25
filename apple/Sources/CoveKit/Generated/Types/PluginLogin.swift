// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A sign-in under way. Every client shows the same one.
public struct PluginLogin: Codable, Hashable, Sendable {
    public var id: String
    /// Counts the steps: an answer names the one it answers.
    public var turn: Int
    /// Absent while the plugin works on the last answer.
    public var step: PluginLoginStep?
    /// Why the sign-in cannot go on: it has to start over. Open enum: unknown values must be
    /// accepted and kept. Values starting with `_` are reserved for extensions.
    public var failure: PluginLogin.Failure?
    /// What was wrong with the last answer, in the plugin's words.
    public var error: String?

    public init(
        id: String,
        turn: Int,
        step: PluginLoginStep? = nil,
        failure: PluginLogin.Failure? = nil,
        error: String? = nil
    ) {
        self.id = id
        self.turn = turn
        self.step = step
        self.failure = failure
        self.error = error
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case turn
        case step
        case failure
        case error
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.turn = try c.decode(Int.self, forKey: .turn)
        self.step = try c.decodeIfPresent(PluginLoginStep.self, forKey: .step)
        self.failure = try c.decodeIfPresent(PluginLogin.Failure.self, forKey: .failure)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.turn < 1 { throw schemaViolation("turn must be at least 1", at: c.codingPath + [CodingKeys.turn]) }
        if self.turn > 9007199254740991 { throw schemaViolation("turn must be at most 9007199254740991", at: c.codingPath + [CodingKeys.turn]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.turn, forKey: .turn)
        try c.encodeIfPresent(self.step, forKey: .step)
        try c.encodeIfPresent(self.failure, forKey: .failure)
        try c.encodeIfPresent(self.error, forKey: .error)
    }

    /// Why the sign-in cannot go on: it has to start over. Open enum: unknown values must be
    /// accepted and kept. Values starting with `_` are reserved for extensions.
    public struct Failure: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `other_account`
        public static let otherAccount = Failure(rawValue: "other_account")
        /// `timed_out`
        public static let timedOut = Failure(rawValue: "timed_out")
        /// `stopped`
        public static let stopped = Failure(rawValue: "stopped")

        /// The values this version knows.
        public static let knownValues: [Failure] = [.otherAccount, .timedOut, .stopped]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

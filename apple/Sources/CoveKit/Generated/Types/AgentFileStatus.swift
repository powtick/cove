// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct AgentFileStatus: Codable, Hashable, Sendable {
    public var agent: String
    /// The kind of managed agent file; `tools` is the entry for `cove mcp` where an agent reads it
    /// from a file. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
    public var kind: AgentFileStatus.Kind
    /// The result of checking or reconciling the file. Open enum: unknown values must be accepted
    /// and kept. Values starting with `_` are reserved for extensions.
    public var state: AgentFileStatus.State
    public var reason: String?
    /// The agent requires a one-time review of new hook definitions.
    public var manualTrust: Bool?

    public init(
        agent: String,
        kind: AgentFileStatus.Kind,
        state: AgentFileStatus.State,
        reason: String? = nil,
        manualTrust: Bool? = nil
    ) {
        self.agent = agent
        self.kind = kind
        self.state = state
        self.reason = reason
        self.manualTrust = manualTrust
    }

    private enum CodingKeys: String, CodingKey {
        case agent
        case kind
        case state
        case reason
        case manualTrust = "manual_trust"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.kind = try c.decode(AgentFileStatus.Kind.self, forKey: .kind)
        self.state = try c.decode(AgentFileStatus.State.self, forKey: .state)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.manualTrust = try c.decodeIfPresent(Bool.self, forKey: .manualTrust)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.agent, forKey: .agent)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.state, forKey: .state)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.manualTrust, forKey: .manualTrust)
    }

    /// The kind of managed agent file; `tools` is the entry for `cove mcp` where an agent reads it
    /// from a file. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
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

        /// `hooks`
        public static let hooks = Kind(rawValue: "hooks")
        /// `skill`
        public static let skill = Kind(rawValue: "skill")
        /// `tools`
        public static let tools = Kind(rawValue: "tools")

        /// The values this version knows.
        public static let knownValues: [Kind] = [.hooks, .skill, .tools]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    /// The result of checking or reconciling the file. Open enum: unknown values must be accepted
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

        /// `ok`
        public static let ok = State(rawValue: "ok")
        /// `repaired`
        public static let repaired = State(rawValue: "repaired")
        /// `needs_repair`
        public static let needsRepair = State(rawValue: "needs_repair")
        /// `conflict`
        public static let conflict = State(rawValue: "conflict")
        /// `corrupt`
        public static let corrupt = State(rawValue: "corrupt")
        /// `needs_trust`
        public static let needsTrust = State(rawValue: "needs_trust")
        /// `skipped`
        public static let skipped = State(rawValue: "skipped")
        /// `error`
        public static let error = State(rawValue: "error")

        /// The values this version knows.
        public static let knownValues: [State] = [.ok, .repaired, .needsRepair, .conflict, .corrupt, .needsTrust, .skipped, .error]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

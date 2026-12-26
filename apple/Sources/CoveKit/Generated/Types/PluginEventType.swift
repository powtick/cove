// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginEventType: Codable, Hashable, Sendable {
    public var type: String
    public var name: String
    /// What a source is called: a group, a repository.
    public var sourceName: String?
    /// What the events with one key have in common: a thread, a pull request.
    public var keyName: String?
    /// Who causes such an event. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public var actor: PluginEventType.ActorType?
    /// The instruction suggested when this event starts an agent.
    public var prompt: String?
    /// One whole event, sent as the test event.
    public var sample: JSONObject?

    public init(
        type: String,
        name: String,
        sourceName: String? = nil,
        keyName: String? = nil,
        actor: PluginEventType.ActorType? = nil,
        prompt: String? = nil,
        sample: JSONObject? = nil
    ) {
        self.type = type
        self.name = name
        self.sourceName = sourceName
        self.keyName = keyName
        self.actor = actor
        self.prompt = prompt
        self.sample = sample
    }

    private enum CodingKeys: String, CodingKey {
        case type
        case name
        case sourceName = "source_name"
        case keyName = "key_name"
        case actor
        case prompt
        case sample
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.type = try c.decode(String.self, forKey: .type)
        self.name = try c.decode(String.self, forKey: .name)
        self.sourceName = try c.decodeIfPresent(String.self, forKey: .sourceName)
        self.keyName = try c.decodeIfPresent(String.self, forKey: .keyName)
        self.actor = try c.decodeIfPresent(PluginEventType.ActorType.self, forKey: .actor)
        self.prompt = try c.decodeIfPresent(String.self, forKey: .prompt)
        self.sample = try c.decodeIfPresent(JSONObject.self, forKey: .sample)
        if self.type.utf16.count > 30 { throw schemaViolation("type must have at most 30 characters", at: c.codingPath + [CodingKeys.type]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.name.utf16.count > 200 { throw schemaViolation("name must have at most 200 characters", at: c.codingPath + [CodingKeys.name]) }
        if let v = self.sourceName {
            if v.utf16.count < 1 { throw schemaViolation("source_name must have at least 1 characters", at: c.codingPath + [CodingKeys.sourceName]) }
            if v.utf16.count > 200 { throw schemaViolation("source_name must have at most 200 characters", at: c.codingPath + [CodingKeys.sourceName]) }
        }
        if let v = self.keyName {
            if v.utf16.count < 1 { throw schemaViolation("key_name must have at least 1 characters", at: c.codingPath + [CodingKeys.keyName]) }
            if v.utf16.count > 200 { throw schemaViolation("key_name must have at most 200 characters", at: c.codingPath + [CodingKeys.keyName]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.type, forKey: .type)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.sourceName, forKey: .sourceName)
        try c.encodeIfPresent(self.keyName, forKey: .keyName)
        try c.encodeIfPresent(self.actor, forKey: .actor)
        try c.encodeIfPresent(self.prompt, forKey: .prompt)
        try c.encodeIfPresent(self.sample, forKey: .sample)
    }

    /// Who causes such an event. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public struct ActorType: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `person`
        public static let person = ActorType(rawValue: "person")
        /// `team`
        public static let team = ActorType(rawValue: "team")
        /// `none`
        public static let none = ActorType(rawValue: "none")

        /// The values this version knows.
        public static let knownValues: [ActorType] = [.person, .team, .none]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

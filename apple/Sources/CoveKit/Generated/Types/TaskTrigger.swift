// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// What starts a run. Kinds a client does not know are kept.
public enum TaskTrigger: Codable, Hashable, Sendable {
    case schedule(TaskTrigger.Schedule)
    case event(TaskTrigger.EventTrigger)
    /// A `kind` this version does not know, or a known one that does not decode, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .schedule: return "schedule"
        case .event: return "event"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        // A known `kind` that does not decode is kept verbatim.
        if let known = try? TaskTrigger(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "schedule":
            self = .schedule(try TaskTrigger.Schedule(from: decoder))
        case "event":
            self = .event(try TaskTrigger.EventTrigger(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .schedule(let value):
            try value.encode(to: encoder)
        case .event(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Schedule: Codable, Hashable, Sendable {
        public var rule: Rule
        /// IANA time zone.
        public var timezone: String

        public init(rule: Rule, timezone: String) {
            self.rule = rule
            self.timezone = timezone
        }

        private enum CodingKeys: String, CodingKey {
            case rule
            case timezone
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.rule = try c.decode(Rule.self, forKey: .rule)
            self.timezone = try c.decode(String.self, forKey: .timezone)
            if self.timezone.utf16.count < 1 { throw schemaViolation("timezone must have at least 1 characters", at: c.codingPath + [CodingKeys.timezone]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("schedule", forKey: ._tag)
            try c.encode(self.rule, forKey: .rule)
            try c.encode(self.timezone, forKey: .timezone)
        }
    }

    public struct EventTrigger: Codable, Hashable, Sendable {
        public var plugin: String
        public var types: [String]
        public var account: String?
        public var unavailable: Bool?
        public var sources: [PluginAccount]?

        public init(
            plugin: String,
            types: [String],
            account: String? = nil,
            unavailable: Bool? = nil,
            sources: [PluginAccount]? = nil
        ) {
            self.plugin = plugin
            self.types = types
            self.account = account
            self.unavailable = unavailable
            self.sources = sources
        }

        private enum CodingKeys: String, CodingKey {
            case plugin
            case types
            case account
            case unavailable
            case sources
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.plugin = try c.decode(String.self, forKey: .plugin)
            self.types = try c.decode([String].self, forKey: .types)
            self.account = try c.decodeIfPresent(String.self, forKey: .account)
            self.unavailable = try c.decodeIfPresent(Bool.self, forKey: .unavailable)
            self.sources = try c.decodeIfPresent([PluginAccount].self, forKey: .sources)
            if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
            if self.types.count < 1 { throw schemaViolation("types must have at least 1 elements", at: c.codingPath + [CodingKeys.types]) }
            for e0 in self.types {
                if e0.utf16.count < 1 { throw schemaViolation("types elements must have at least 1 characters", at: c.codingPath + [CodingKeys.types]) }
            }
            if let v = self.account {
                if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
            }
            if let v = self.sources {
                if v.count < 1 { throw schemaViolation("sources must have at least 1 elements", at: c.codingPath + [CodingKeys.sources]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("event", forKey: ._tag)
            try c.encode(self.plugin, forKey: .plugin)
            try c.encode(self.types, forKey: .types)
            try c.encodeIfPresent(self.account, forKey: .account)
            try c.encodeIfPresent(self.unavailable, forKey: .unavailable)
            try c.encodeIfPresent(self.sources, forKey: .sources)
        }
    }
}

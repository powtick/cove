// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// What starts a run. Kinds a client does not know are kept.
public enum TaskTrigger: Codable, Hashable, Sendable {
    case schedule(TaskTrigger.Schedule)
    /// A `kind` this version does not know, or a known one that does not decode, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .schedule: return "schedule"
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
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .schedule(let value):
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
}

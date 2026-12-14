// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// When a task runs, in its time zone. Clients word it from shared use cases; the hub only computes
/// times.
public enum Rule: Codable, Hashable, Sendable {
    case daily(time: String)
    case weekdays(time: String)
    case weekly(Rule.Weekly)
    case every(minutes: Int)
    case once(at: String)
    case cron(expr: String)
    /// A `kind` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .daily: return "daily"
        case .weekdays: return "weekdays"
        case .weekly: return "weekly"
        case .every: return "every"
        case .once: return "once"
        case .cron: return "cron"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        if let known = try Rule(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "daily":
            let value = try c.decode(String.self, forKey: AnyCodingKey("time"))
            self = .daily(time: value)
        case "weekdays":
            let value = try c.decode(String.self, forKey: AnyCodingKey("time"))
            self = .weekdays(time: value)
        case "weekly":
            self = .weekly(try Rule.Weekly(from: decoder))
        case "every":
            let value = try c.decode(Int.self, forKey: AnyCodingKey("minutes"))
            if value < 1 { throw schemaViolation("minutes must be at least 1", at: c.codingPath + [AnyCodingKey("minutes")]) }
            if value > 9007199254740991 { throw schemaViolation("minutes must be at most 9007199254740991", at: c.codingPath + [AnyCodingKey("minutes")]) }
            self = .every(minutes: value)
        case "once":
            let value = try c.decode(String.self, forKey: AnyCodingKey("at"))
            self = .once(at: value)
        case "cron":
            let value = try c.decode(String.self, forKey: AnyCodingKey("expr"))
            self = .cron(expr: value)
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .daily(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("daily", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("time"))
        case .weekdays(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("weekdays", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("time"))
        case .weekly(let value):
            try value.encode(to: encoder)
        case .every(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("every", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("minutes"))
        case .once(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("once", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("at"))
        case .cron(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("cron", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("expr"))
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Weekly: Codable, Hashable, Sendable {
        /// 0 is Sunday.
        public var days: [Int]
        /// Local time `HH:MM`.
        public var time: String

        public init(days: [Int], time: String) {
            self.days = days
            self.time = time
        }

        private enum CodingKeys: String, CodingKey {
            case days
            case time
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.days = try c.decode([Int].self, forKey: .days)
            self.time = try c.decode(String.self, forKey: .time)
            if self.days.count < 1 { throw schemaViolation("days must have at least 1 elements", at: c.codingPath + [CodingKeys.days]) }
            for e0 in self.days {
                if e0 < 0 { throw schemaViolation("days elements must be at least 0", at: c.codingPath + [CodingKeys.days]) }
                if e0 > 6 { throw schemaViolation("days elements must be at most 6", at: c.codingPath + [CodingKeys.days]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("weekly", forKey: ._tag)
            try c.encode(self.days, forKey: .days)
            try c.encode(self.time, forKey: .time)
        }
    }
}

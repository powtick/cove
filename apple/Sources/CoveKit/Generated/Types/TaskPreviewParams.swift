// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskPreviewParams: Codable, Hashable, Sendable {
    public var rule: Rule
    /// IANA time zone.
    public var timezone: String
    public var count: Int?

    public init(rule: Rule, timezone: String, count: Int? = nil) {
        self.rule = rule
        self.timezone = timezone
        self.count = count
    }

    private enum CodingKeys: String, CodingKey {
        case rule
        case timezone
        case count
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.rule = try c.decode(Rule.self, forKey: .rule)
        self.timezone = try c.decode(String.self, forKey: .timezone)
        self.count = try c.decodeIfPresent(Int.self, forKey: .count)
        if self.timezone.utf16.count < 1 { throw schemaViolation("timezone must have at least 1 characters", at: c.codingPath + [CodingKeys.timezone]) }
        if let v = self.count {
            if v < 1 { throw schemaViolation("count must be at least 1", at: c.codingPath + [CodingKeys.count]) }
            if v > 10 { throw schemaViolation("count must be at most 10", at: c.codingPath + [CodingKeys.count]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.rule, forKey: .rule)
        try c.encode(self.timezone, forKey: .timezone)
        try c.encodeIfPresent(self.count, forKey: .count)
    }
}

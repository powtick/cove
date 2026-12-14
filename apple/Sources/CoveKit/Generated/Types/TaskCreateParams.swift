// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskCreateParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var name: String
    public var rule: Rule
    /// IANA time zone.
    public var timezone: String
    public var action: TaskAction
    public var paused: Bool?

    public init(
        requestID: String,
        name: String,
        rule: Rule,
        timezone: String,
        action: TaskAction,
        paused: Bool? = nil
    ) {
        self.requestID = requestID
        self.name = name
        self.rule = rule
        self.timezone = timezone
        self.action = action
        self.paused = paused
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case name
        case rule
        case timezone
        case action
        case paused
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.name = try c.decode(String.self, forKey: .name)
        self.rule = try c.decode(Rule.self, forKey: .rule)
        self.timezone = try c.decode(String.self, forKey: .timezone)
        self.action = try c.decode(TaskAction.self, forKey: .action)
        self.paused = try c.decodeIfPresent(Bool.self, forKey: .paused)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.timezone.utf16.count < 1 { throw schemaViolation("timezone must have at least 1 characters", at: c.codingPath + [CodingKeys.timezone]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.rule, forKey: .rule)
        try c.encode(self.timezone, forKey: .timezone)
        try c.encode(self.action, forKey: .action)
        try c.encodeIfPresent(self.paused, forKey: .paused)
    }
}

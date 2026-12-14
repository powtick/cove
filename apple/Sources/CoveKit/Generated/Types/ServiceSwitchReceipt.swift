// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One service switch in the session history. A successful switch also stamps the triggering input.
public struct ServiceSwitchReceipt: Codable, Hashable, Sendable {
    public var id: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var at: Timestamp
    /// The prompt that triggered the switch. A failed switch does not submit this input.
    public var inputID: String
    public var target: PendingSwitch
    public var outcome: ServiceSwitchReceipt.Outcome
    public var reason: ServiceSwitchReason?
    /// The previous selection if the hub confirmed it is still in effect.
    public var restored: PendingSwitch?

    public init(
        id: String,
        at: Timestamp,
        inputID: String,
        target: PendingSwitch,
        outcome: ServiceSwitchReceipt.Outcome,
        reason: ServiceSwitchReason? = nil,
        restored: PendingSwitch? = nil
    ) {
        self.id = id
        self.at = at
        self.inputID = inputID
        self.target = target
        self.outcome = outcome
        self.reason = reason
        self.restored = restored
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case at
        case inputID = "input_id"
        case target
        case outcome
        case reason
        case restored
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.at = try c.decode(Timestamp.self, forKey: .at)
        self.inputID = try c.decode(String.self, forKey: .inputID)
        self.target = try c.decode(PendingSwitch.self, forKey: .target)
        self.outcome = try c.decode(ServiceSwitchReceipt.Outcome.self, forKey: .outcome)
        self.reason = try c.decodeIfPresent(ServiceSwitchReason.self, forKey: .reason)
        self.restored = try c.decodeIfPresent(PendingSwitch.self, forKey: .restored)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.inputID.utf16.count < 1 { throw schemaViolation("input_id must have at least 1 characters", at: c.codingPath + [CodingKeys.inputID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.at, forKey: .at)
        try c.encode(self.inputID, forKey: .inputID)
        try c.encode(self.target, forKey: .target)
        try c.encode(self.outcome, forKey: .outcome)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.restored, forKey: .restored)
    }

    public enum Outcome: String, Codable, Hashable, Sendable, CaseIterable {
        case switched
        case failed
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginAnswerParams: Codable, Hashable, Sendable {
    public var approval: String
    public var allow: Bool
    public var reason: String?
    public var choices: JSONObject?

    public init(approval: String, allow: Bool, reason: String? = nil, choices: JSONObject? = nil) {
        self.approval = approval
        self.allow = allow
        self.reason = reason
        self.choices = choices
    }

    private enum CodingKeys: String, CodingKey {
        case approval
        case allow
        case reason
        case choices
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.approval = try c.decode(String.self, forKey: .approval)
        self.allow = try c.decode(Bool.self, forKey: .allow)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.choices = try c.decodeIfPresent(JSONObject.self, forKey: .choices)
        if self.approval.utf16.count < 1 { throw schemaViolation("approval must have at least 1 characters", at: c.codingPath + [CodingKeys.approval]) }
        if let v = self.reason {
            if v.utf16.count > 2000 { throw schemaViolation("reason must have at most 2000 characters", at: c.codingPath + [CodingKeys.reason]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.approval, forKey: .approval)
        try c.encode(self.allow, forKey: .allow)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.choices, forKey: .choices)
    }
}

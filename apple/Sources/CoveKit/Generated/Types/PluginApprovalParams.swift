// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginApprovalParams: Codable, Hashable, Sendable {
    public var approval: String

    public init(approval: String) {
        self.approval = approval
    }

    private enum CodingKeys: String, CodingKey {
        case approval
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.approval = try c.decode(String.self, forKey: .approval)
        if self.approval.utf16.count < 1 { throw schemaViolation("approval must have at least 1 characters", at: c.codingPath + [CodingKeys.approval]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.approval, forKey: .approval)
    }
}

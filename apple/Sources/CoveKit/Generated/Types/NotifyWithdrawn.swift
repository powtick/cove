// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct NotifyWithdrawn: Codable, Hashable, Sendable {
    public var ids: [String]

    public init(ids: [String]) {
        self.ids = ids
    }

    private enum CodingKeys: String, CodingKey {
        case ids
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ids = try c.decode([String].self, forKey: .ids)
        for e0 in self.ids {
            if e0.utf16.count < 1 { throw schemaViolation("ids elements must have at least 1 characters", at: c.codingPath + [CodingKeys.ids]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.ids, forKey: .ids)
    }
}

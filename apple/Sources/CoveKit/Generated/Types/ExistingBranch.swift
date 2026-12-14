// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Check out an existing branch.
public struct ExistingBranch: Codable, Hashable, Sendable {
    /// A local branch, or a remote one as `<remote>/<branch>`: that gets a local branch of the same
    /// name tracking it.
    public var existing: String

    public init(existing: String) {
        self.existing = existing
    }

    private enum CodingKeys: String, CodingKey {
        case existing
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.existing = try c.decode(String.self, forKey: .existing)
        if self.existing.utf16.count < 1 { throw schemaViolation("existing must have at least 1 characters", at: c.codingPath + [CodingKeys.existing]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.existing, forKey: .existing)
    }
}

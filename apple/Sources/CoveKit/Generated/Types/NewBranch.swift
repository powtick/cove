// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Make a new branch.
public struct NewBranch: Codable, Hashable, Sendable {
    /// Default: the worktree's name.
    public var new: String?
    /// Default: the repository's current branch.
    public var base: String?

    public init(new: String? = nil, base: String? = nil) {
        self.new = new
        self.base = base
    }

    private enum CodingKeys: String, CodingKey {
        case new
        case base
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.new = try c.decodeIfPresent(String.self, forKey: .new)
        self.base = try c.decodeIfPresent(String.self, forKey: .base)
        if let v = self.new {
            if v.utf16.count < 1 { throw schemaViolation("new must have at least 1 characters", at: c.codingPath + [CodingKeys.new]) }
        }
        if let v = self.base {
            if v.utf16.count < 1 { throw schemaViolation("base must have at least 1 characters", at: c.codingPath + [CodingKeys.base]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.new, forKey: .new)
        try c.encodeIfPresent(self.base, forKey: .base)
    }
}

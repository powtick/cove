// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct WorktreeRemoveParams: Codable, Hashable, Sendable {
    public var worktree: String
    public var force: Bool?

    public init(worktree: String, force: Bool? = nil) {
        self.worktree = worktree
        self.force = force
    }

    private enum CodingKeys: String, CodingKey {
        case worktree
        case force
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.worktree = try c.decode(String.self, forKey: .worktree)
        self.force = try c.decodeIfPresent(Bool.self, forKey: .force)
        if self.worktree.utf16.count < 1 { throw schemaViolation("worktree must have at least 1 characters", at: c.codingPath + [CodingKeys.worktree]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.worktree, forKey: .worktree)
        try c.encodeIfPresent(self.force, forKey: .force)
    }
}

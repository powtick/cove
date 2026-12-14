// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct WorktreeCreateResult: Codable, Hashable, Sendable {
    public var worktree: Worktree

    public init(worktree: Worktree) {
        self.worktree = worktree
    }

    private enum CodingKeys: String, CodingKey {
        case worktree
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.worktree = try c.decode(Worktree.self, forKey: .worktree)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.worktree, forKey: .worktree)
    }
}

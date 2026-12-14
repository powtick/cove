// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A branch of a repository: local ones by name, then remote ones by name.
public struct RepoBranch: Codable, Hashable, Sendable {
    /// What `existing` takes: a local branch, or a remote one as `<remote>/<branch>`.
    public var name: String
    /// Set on a remote branch. One with a local branch of the same name is listed only as that
    /// local branch.
    public var remote: String?
    /// The worktree it is checked out in.
    public var worktree: String?

    public init(name: String, remote: String? = nil, worktree: String? = nil) {
        self.name = name
        self.remote = remote
        self.worktree = worktree
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case remote
        case worktree
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.remote = try c.decodeIfPresent(String.self, forKey: .remote)
        self.worktree = try c.decodeIfPresent(String.self, forKey: .worktree)
        if let v = self.worktree {
            if v.utf16.count < 1 { throw schemaViolation("worktree must have at least 1 characters", at: c.codingPath + [CodingKeys.worktree]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.remote, forKey: .remote)
        try c.encodeIfPresent(self.worktree, forKey: .worktree)
    }
}

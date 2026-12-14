// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A worktree to make, in `<the device's worktree root>/<the repository's directory>/<name>`.
public struct NewWorktree: Codable, Hashable, Sendable {
    public var workspace: String
    /// Default: two words picked by the request id.
    public var name: WorktreeName?
    /// Default: a new branch named after the worktree, from the repository's current branch.
    public var branch: WorktreeBranch?

    public init(workspace: String, name: WorktreeName? = nil, branch: WorktreeBranch? = nil) {
        self.workspace = workspace
        self.name = name
        self.branch = branch
    }

    private enum CodingKeys: String, CodingKey {
        case workspace
        case name
        case branch
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        self.name = try c.decodeIfPresent(WorktreeName.self, forKey: .name)
        self.branch = try c.decodeIfPresent(WorktreeBranch.self, forKey: .branch)
        if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.name, forKey: .name)
        try c.encodeIfPresent(self.branch, forKey: .branch)
    }
}

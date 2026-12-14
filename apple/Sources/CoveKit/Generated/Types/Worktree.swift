// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A checkout of a repository on a node.
public struct Worktree: Codable, Hashable, Sendable {
    public var id: String
    /// Its directory's name: what `cove create --worktree` finds it by.
    public var name: String
    /// Absolute path on the node.
    public var path: String
    public var branch: String?
    public var detached: Bool?
    /// The repository's main worktree.
    public var main: Bool
    /// Files with uncommitted changes.
    public var uncommitted: Int?
    public var liveSessions: Int

    public init(
        id: String,
        name: String,
        path: String,
        branch: String? = nil,
        detached: Bool? = nil,
        main: Bool,
        uncommitted: Int? = nil,
        liveSessions: Int
    ) {
        self.id = id
        self.name = name
        self.path = path
        self.branch = branch
        self.detached = detached
        self.main = main
        self.uncommitted = uncommitted
        self.liveSessions = liveSessions
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case path
        case branch
        case detached
        case main
        case uncommitted
        case liveSessions = "live_sessions"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.path = try c.decode(String.self, forKey: .path)
        self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
        self.detached = try c.decodeIfPresent(Bool.self, forKey: .detached)
        self.main = try c.decode(Bool.self, forKey: .main)
        self.uncommitted = try c.decodeIfPresent(Int.self, forKey: .uncommitted)
        self.liveSessions = try c.decode(Int.self, forKey: .liveSessions)
        if let v = self.uncommitted {
            if v < 0 { throw schemaViolation("uncommitted must be at least 0", at: c.codingPath + [CodingKeys.uncommitted]) }
            if v > 9007199254740991 { throw schemaViolation("uncommitted must be at most 9007199254740991", at: c.codingPath + [CodingKeys.uncommitted]) }
        }
        if self.liveSessions < 0 { throw schemaViolation("live_sessions must be at least 0", at: c.codingPath + [CodingKeys.liveSessions]) }
        if self.liveSessions > 9007199254740991 { throw schemaViolation("live_sessions must be at most 9007199254740991", at: c.codingPath + [CodingKeys.liveSessions]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.branch, forKey: .branch)
        try c.encodeIfPresent(self.detached, forKey: .detached)
        try c.encode(self.main, forKey: .main)
        try c.encodeIfPresent(self.uncommitted, forKey: .uncommitted)
        try c.encode(self.liveSessions, forKey: .liveSessions)
    }
}

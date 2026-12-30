// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A repository or plain directory registered on a node (`Workspace` in the docs).
public struct CoveWorkspace: Codable, Hashable, Sendable {
    /// The ABP workspace id.
    public var id: String
    public var device: String
    /// Current topic name or last name at dissolution, supplied by the hub.
    public var homeName: String?
    /// Topic id when this workspace is a topic home. Exclude it from repository pickers.
    public var homeTopic: String?
    /// Zero-based position in this device’s project list.
    public var position: Int?
    public var kind: CoveWorkspace.Kind
    public var name: String
    /// Absolute path on the node.
    public var path: String
    public var repo: CoveWorkspace.Repo?
    /// Where its new worktrees go, absolute: `<the device's worktree root>/<the repository's
    /// directory>`; a new one is `<worktrees_dir>/<name>`. Only on a git repository.
    public var worktreesDir: String?
    public var worktrees: [Worktree]

    public init(
        id: String,
        device: String,
        homeName: String? = nil,
        homeTopic: String? = nil,
        position: Int? = nil,
        kind: CoveWorkspace.Kind,
        name: String,
        path: String,
        repo: CoveWorkspace.Repo? = nil,
        worktreesDir: String? = nil,
        worktrees: [Worktree]
    ) {
        self.id = id
        self.device = device
        self.homeName = homeName
        self.homeTopic = homeTopic
        self.position = position
        self.kind = kind
        self.name = name
        self.path = path
        self.repo = repo
        self.worktreesDir = worktreesDir
        self.worktrees = worktrees
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case device
        case homeName = "home_name"
        case homeTopic = "home_topic"
        case position
        case kind
        case name
        case path
        case repo
        case worktreesDir = "worktrees_dir"
        case worktrees
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.device = try c.decode(String.self, forKey: .device)
        self.homeName = try c.decodeIfPresent(String.self, forKey: .homeName)
        self.homeTopic = try c.decodeIfPresent(String.self, forKey: .homeTopic)
        self.position = try c.decodeIfPresent(Int.self, forKey: .position)
        self.kind = try c.decode(CoveWorkspace.Kind.self, forKey: .kind)
        self.name = try c.decode(String.self, forKey: .name)
        self.path = try c.decode(String.self, forKey: .path)
        self.repo = try c.decodeIfPresent(CoveWorkspace.Repo.self, forKey: .repo)
        self.worktreesDir = try c.decodeIfPresent(String.self, forKey: .worktreesDir)
        self.worktrees = try c.decode([Worktree].self, forKey: .worktrees)
        if let v = self.position {
            if v < 0 { throw schemaViolation("position must be at least 0", at: c.codingPath + [CodingKeys.position]) }
            if v > 9007199254740991 { throw schemaViolation("position must be at most 9007199254740991", at: c.codingPath + [CodingKeys.position]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.device, forKey: .device)
        try c.encodeIfPresent(self.homeName, forKey: .homeName)
        try c.encodeIfPresent(self.homeTopic, forKey: .homeTopic)
        try c.encodeIfPresent(self.position, forKey: .position)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.repo, forKey: .repo)
        try c.encodeIfPresent(self.worktreesDir, forKey: .worktreesDir)
        try c.encode(self.worktrees, forKey: .worktrees)
    }

    public enum Kind: String, Codable, Hashable, Sendable, CaseIterable {
        case git
        case dir
    }

    public struct Repo: Codable, Hashable, Sendable {
        public var name: String?
        public var identity: String?

        public init(name: String? = nil, identity: String? = nil) {
            self.name = name
            self.identity = identity
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case identity
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decodeIfPresent(String.self, forKey: .name)
            self.identity = try c.decodeIfPresent(String.self, forKey: .identity)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.name, forKey: .name)
            try c.encodeIfPresent(self.identity, forKey: .identity)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A main session and the sessions it sent out, directly or not. Which sessions are in it:
/// `CoveSession.topic`.
public struct SessionTopic: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    /// Checkout of the main session, on the destination list.
    public var repo: String?
    public var home: TopicHome?
    public var repos: [TopicRepo]?
    /// The session the user talks to. It can be closed while the topic goes on.
    public var mainSession: String
    /// Its sessions that are not closed, the main one included.
    public var `open`: Int
    /// Those of them that wait for the user.
    public var waiting: Int
    public var closed: Int
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var createdAt: Timestamp
    /// Last renamed, given another main session or saved with a repository list.
    public var updatedAt: Timestamp

    public init(
        id: String,
        name: String,
        repo: String? = nil,
        home: TopicHome? = nil,
        repos: [TopicRepo]? = nil,
        mainSession: String,
        `open`: Int,
        waiting: Int,
        closed: Int,
        version: Int,
        createdAt: Timestamp,
        updatedAt: Timestamp
    ) {
        self.id = id
        self.name = name
        self.repo = repo
        self.home = home
        self.repos = repos
        self.mainSession = mainSession
        self.open = `open`
        self.waiting = waiting
        self.closed = closed
        self.version = version
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case repo
        case home
        case repos
        case mainSession = "main_session"
        case `open`
        case waiting
        case closed
        case version
        case createdAt = "created_at"
        case updatedAt = "updated_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.repo = try c.decodeIfPresent(String.self, forKey: .repo)
        self.home = try c.decodeIfPresent(TopicHome.self, forKey: .home)
        self.repos = try c.decodeIfPresent([TopicRepo].self, forKey: .repos)
        self.mainSession = try c.decode(String.self, forKey: .mainSession)
        self.open = try c.decode(Int.self, forKey: .open)
        self.waiting = try c.decode(Int.self, forKey: .waiting)
        self.closed = try c.decode(Int.self, forKey: .closed)
        self.version = try c.decode(Int.self, forKey: .version)
        self.createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        self.updatedAt = try c.decode(Timestamp.self, forKey: .updatedAt)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.mainSession.utf16.count < 1 { throw schemaViolation("main_session must have at least 1 characters", at: c.codingPath + [CodingKeys.mainSession]) }
        if self.open < 0 { throw schemaViolation("open must be at least 0", at: c.codingPath + [CodingKeys.open]) }
        if self.open > 9007199254740991 { throw schemaViolation("open must be at most 9007199254740991", at: c.codingPath + [CodingKeys.open]) }
        if self.waiting < 0 { throw schemaViolation("waiting must be at least 0", at: c.codingPath + [CodingKeys.waiting]) }
        if self.waiting > 9007199254740991 { throw schemaViolation("waiting must be at most 9007199254740991", at: c.codingPath + [CodingKeys.waiting]) }
        if self.closed < 0 { throw schemaViolation("closed must be at least 0", at: c.codingPath + [CodingKeys.closed]) }
        if self.closed > 9007199254740991 { throw schemaViolation("closed must be at most 9007199254740991", at: c.codingPath + [CodingKeys.closed]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.repo, forKey: .repo)
        try c.encodeIfPresent(self.home, forKey: .home)
        try c.encodeIfPresent(self.repos, forKey: .repos)
        try c.encode(self.mainSession, forKey: .mainSession)
        try c.encode(self.open, forKey: .open)
        try c.encode(self.waiting, forKey: .waiting)
        try c.encode(self.closed, forKey: .closed)
        try c.encode(self.version, forKey: .version)
        try c.encode(self.createdAt, forKey: .createdAt)
        try c.encode(self.updatedAt, forKey: .updatedAt)
    }
}

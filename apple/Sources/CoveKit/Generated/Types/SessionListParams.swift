// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionListParams: Codable, Hashable, Sendable {
    /// Default `false`: only active sessions.
    public var archived: Bool?
    /// Include both groups, ordered by (opened_at, id).
    public var includeArchived: Bool?
    /// Only this session. CLI references may be ids or names.
    public var session: String?
    /// Only sessions created by this session id. On the CLI, me means the authenticated session.
    public var by: String?
    public var query: String?
    /// Newest activity first, including across groups.
    public var recent: Bool?
    public var agentsOnly: Bool?
    public var device: String?
    /// Only the sessions of this topic.
    public var topic: String?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(
        archived: Bool? = nil,
        includeArchived: Bool? = nil,
        session: String? = nil,
        by: String? = nil,
        query: String? = nil,
        recent: Bool? = nil,
        agentsOnly: Bool? = nil,
        device: String? = nil,
        topic: String? = nil,
        after: String? = nil,
        limit: Int? = nil
    ) {
        self.archived = archived
        self.includeArchived = includeArchived
        self.session = session
        self.by = by
        self.query = query
        self.recent = recent
        self.agentsOnly = agentsOnly
        self.device = device
        self.topic = topic
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case archived
        case includeArchived = "include_archived"
        case session
        case by
        case query
        case recent
        case agentsOnly = "agents_only"
        case device
        case topic
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.archived = try c.decodeIfPresent(Bool.self, forKey: .archived)
        self.includeArchived = try c.decodeIfPresent(Bool.self, forKey: .includeArchived)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.by = try c.decodeIfPresent(String.self, forKey: .by)
        self.query = try c.decodeIfPresent(String.self, forKey: .query)
        self.recent = try c.decodeIfPresent(Bool.self, forKey: .recent)
        self.agentsOnly = try c.decodeIfPresent(Bool.self, forKey: .agentsOnly)
        self.device = try c.decodeIfPresent(String.self, forKey: .device)
        self.topic = try c.decodeIfPresent(String.self, forKey: .topic)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
        if let v = self.by {
            if v.utf16.count < 1 { throw schemaViolation("by must have at least 1 characters", at: c.codingPath + [CodingKeys.by]) }
        }
        if let v = self.device {
            if v.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        }
        if let v = self.topic {
            if v.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
        }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.archived, forKey: .archived)
        try c.encodeIfPresent(self.includeArchived, forKey: .includeArchived)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.by, forKey: .by)
        try c.encodeIfPresent(self.query, forKey: .query)
        try c.encodeIfPresent(self.recent, forKey: .recent)
        try c.encodeIfPresent(self.agentsOnly, forKey: .agentsOnly)
        try c.encodeIfPresent(self.device, forKey: .device)
        try c.encodeIfPresent(self.topic, forKey: .topic)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

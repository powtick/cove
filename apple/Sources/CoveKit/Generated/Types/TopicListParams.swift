// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicListParams: Codable, Hashable, Sendable {
    public var query: String?
    public var recent: Bool?
    public var agentsOnly: Bool?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(
        query: String? = nil,
        recent: Bool? = nil,
        agentsOnly: Bool? = nil,
        after: String? = nil,
        limit: Int? = nil
    ) {
        self.query = query
        self.recent = recent
        self.agentsOnly = agentsOnly
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case query
        case recent
        case agentsOnly = "agents_only"
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.query = try c.decodeIfPresent(String.self, forKey: .query)
        self.recent = try c.decodeIfPresent(Bool.self, forKey: .recent)
        self.agentsOnly = try c.decodeIfPresent(Bool.self, forKey: .agentsOnly)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.query, forKey: .query)
        try c.encodeIfPresent(self.recent, forKey: .recent)
        try c.encodeIfPresent(self.agentsOnly, forKey: .agentsOnly)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

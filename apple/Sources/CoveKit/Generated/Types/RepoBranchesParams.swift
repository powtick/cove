// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RepoBranchesParams: Codable, Hashable, Sendable {
    public var workspace: String
    public var query: String?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(workspace: String, query: String? = nil, after: String? = nil, limit: Int? = nil) {
        self.workspace = workspace
        self.query = query
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case workspace
        case query
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        self.query = try c.decodeIfPresent(String.self, forKey: .query)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.query, forKey: .query)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

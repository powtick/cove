// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct AuditListParams: Codable, Hashable, Sendable {
    public var session: String?
    public var target: String?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(session: String? = nil, target: String? = nil, after: String? = nil, limit: Int? = nil) {
        self.session = session
        self.target = target
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case target
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.target = try c.decodeIfPresent(String.self, forKey: .target)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
        if let v = self.target {
            if v.utf16.count < 1 { throw schemaViolation("target must have at least 1 characters", at: c.codingPath + [CodingKeys.target]) }
        }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.target, forKey: .target)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

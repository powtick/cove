// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsListParams: Codable, Hashable, Sendable {
    public var session: String
    /// Absolute path on the node.
    public var path: String
    public var onlyChanged: Bool?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(session: String, path: String, onlyChanged: Bool? = nil, after: String? = nil, limit: Int? = nil) {
        self.session = session
        self.path = path
        self.onlyChanged = onlyChanged
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case path
        case onlyChanged = "only_changed"
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.path = try c.decode(String.self, forKey: .path)
        self.onlyChanged = try c.decodeIfPresent(Bool.self, forKey: .onlyChanged)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.onlyChanged, forKey: .onlyChanged)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

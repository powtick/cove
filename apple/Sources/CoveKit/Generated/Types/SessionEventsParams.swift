// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionEventsParams: Codable, Hashable, Sendable {
    public var cursor: Cursor?
    /// Default 50, at most 200.
    public var limit: Int?
    public var sessions: [String]?

    public init(cursor: Cursor? = nil, limit: Int? = nil, sessions: [String]? = nil) {
        self.cursor = cursor
        self.limit = limit
        self.sessions = sessions
    }

    private enum CodingKeys: String, CodingKey {
        case cursor
        case limit
        case sessions
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.cursor = try c.decodeIfPresent(Cursor.self, forKey: .cursor)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        self.sessions = try c.decodeIfPresent([String].self, forKey: .sessions)
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
        if let v = self.sessions {
            for e0 in v {
                if e0.utf16.count < 1 { throw schemaViolation("sessions elements must have at least 1 characters", at: c.codingPath + [CodingKeys.sessions]) }
            }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.cursor, forKey: .cursor)
        try c.encodeIfPresent(self.limit, forKey: .limit)
        try c.encodeIfPresent(self.sessions, forKey: .sessions)
    }
}

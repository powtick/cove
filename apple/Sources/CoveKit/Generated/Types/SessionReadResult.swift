// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionReadResult: Codable, Hashable, Sendable {
    public var session: String
    public var turns: [SessionReadResult.TurnSessionReadResult]
    public var screen: SessionReadResult.Screen?

    public init(
        session: String,
        turns: [SessionReadResult.TurnSessionReadResult],
        screen: SessionReadResult.Screen? = nil
    ) {
        self.session = session
        self.turns = turns
        self.screen = screen
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case turns
        case screen
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.turns = try c.decode([SessionReadResult.TurnSessionReadResult].self, forKey: .turns)
        self.screen = try c.decodeIfPresent(SessionReadResult.Screen.self, forKey: .screen)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.turns, forKey: .turns)
        try c.encodeIfPresent(self.screen, forKey: .screen)
    }

    public struct TurnSessionReadResult: Codable, Hashable, Sendable {
        public var id: String
        /// What the user wrote in this turn, in order.
        public var user: [String]
        /// What the agent answered in this turn, in order.
        public var replies: [String]

        public init(id: String, user: [String], replies: [String]) {
            self.id = id
            self.user = user
            self.replies = replies
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case user
            case replies
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.user = try c.decode([String].self, forKey: .user)
            self.replies = try c.decode([String].self, forKey: .replies)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.user, forKey: .user)
            try c.encode(self.replies, forKey: .replies)
        }
    }

    public struct Screen: Codable, Hashable, Sendable {
        public var cols: Int
        public var rows: Int
        /// One string per row, trailing spaces trimmed.
        public var lines: [String]

        public init(cols: Int, rows: Int, lines: [String]) {
            self.cols = cols
            self.rows = rows
            self.lines = lines
        }

        private enum CodingKeys: String, CodingKey {
            case cols
            case rows
            case lines
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cols = try c.decode(Int.self, forKey: .cols)
            self.rows = try c.decode(Int.self, forKey: .rows)
            self.lines = try c.decode([String].self, forKey: .lines)
            if self.cols < 1 { throw schemaViolation("cols must be at least 1", at: c.codingPath + [CodingKeys.cols]) }
            if self.cols > 9007199254740991 { throw schemaViolation("cols must be at most 9007199254740991", at: c.codingPath + [CodingKeys.cols]) }
            if self.rows < 1 { throw schemaViolation("rows must be at least 1", at: c.codingPath + [CodingKeys.rows]) }
            if self.rows > 9007199254740991 { throw schemaViolation("rows must be at most 9007199254740991", at: c.codingPath + [CodingKeys.rows]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.cols, forKey: .cols)
            try c.encode(self.rows, forKey: .rows)
            try c.encode(self.lines, forKey: .lines)
        }
    }
}

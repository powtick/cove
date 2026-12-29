// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionReadParams: Codable, Hashable, Sendable {
    public var session: String
    /// Read only the turn that received this input and report its delivery state.
    public var inputID: String?
    /// How many of the latest turns; default 1.
    public var turns: Int?
    /// Only the last reply of the newest turn that has one: the last `phase: final` message when
    /// there is one, else the last answer; a running turn without answers falls back to the
    /// previous turn. Takes precedence over `turns`.
    public var latest: Bool?
    /// Also read the terminal's visible screen; needs the session's node online.
    public var screen: Bool?

    public init(session: String, inputID: String? = nil, turns: Int? = nil, latest: Bool? = nil, screen: Bool? = nil) {
        self.session = session
        self.inputID = inputID
        self.turns = turns
        self.latest = latest
        self.screen = screen
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case inputID = "input_id"
        case turns
        case latest
        case screen
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.inputID = try c.decodeIfPresent(String.self, forKey: .inputID)
        self.turns = try c.decodeIfPresent(Int.self, forKey: .turns)
        self.latest = try c.decodeIfPresent(Bool.self, forKey: .latest)
        self.screen = try c.decodeIfPresent(Bool.self, forKey: .screen)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if let v = self.inputID {
            if v.utf16.count < 1 { throw schemaViolation("input_id must have at least 1 characters", at: c.codingPath + [CodingKeys.inputID]) }
        }
        if let v = self.turns {
            if v < 1 { throw schemaViolation("turns must be at least 1", at: c.codingPath + [CodingKeys.turns]) }
            if v > 100 { throw schemaViolation("turns must be at most 100", at: c.codingPath + [CodingKeys.turns]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.inputID, forKey: .inputID)
        try c.encodeIfPresent(self.turns, forKey: .turns)
        try c.encodeIfPresent(self.latest, forKey: .latest)
        try c.encodeIfPresent(self.screen, forKey: .screen)
    }
}

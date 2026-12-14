// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct NodeRemoveResult: Codable, Hashable, Sendable {
    public var endedSessions: Int

    public init(endedSessions: Int) {
        self.endedSessions = endedSessions
    }

    private enum CodingKeys: String, CodingKey {
        case endedSessions = "ended_sessions"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.endedSessions = try c.decode(Int.self, forKey: .endedSessions)
        if self.endedSessions < 0 { throw schemaViolation("ended_sessions must be at least 0", at: c.codingPath + [CodingKeys.endedSessions]) }
        if self.endedSessions > 9007199254740991 { throw schemaViolation("ended_sessions must be at most 9007199254740991", at: c.codingPath + [CodingKeys.endedSessions]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.endedSessions, forKey: .endedSessions)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PresenceReportParams: Codable, Hashable, Sendable {
    public var active: Bool
    public var foregroundSession: Patch<String>
    /// Every session on screen, when there are several. Taken together with `foreground_session`.
    public var foregroundSessions: [String]?

    public init(active: Bool, foregroundSession: Patch<String> = .absent, foregroundSessions: [String]? = nil) {
        self.active = active
        self.foregroundSession = foregroundSession
        self.foregroundSessions = foregroundSessions
    }

    private enum CodingKeys: String, CodingKey {
        case active
        case foregroundSession = "foreground_session"
        case foregroundSessions = "foreground_sessions"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.active = try c.decode(Bool.self, forKey: .active)
        self.foregroundSession = try c.decodePatch(String.self, forKey: .foregroundSession)
        self.foregroundSessions = try c.decodeIfPresent([String].self, forKey: .foregroundSessions)
        if case .value(let v) = self.foregroundSession {
            if v.utf16.count < 1 { throw schemaViolation("foreground_session must have at least 1 characters", at: c.codingPath + [CodingKeys.foregroundSession]) }
        }
        if let v = self.foregroundSessions {
            if v.count > 8 { throw schemaViolation("foreground_sessions must have at most 8 elements", at: c.codingPath + [CodingKeys.foregroundSessions]) }
            for e0 in v {
                if e0.utf16.count < 1 { throw schemaViolation("foreground_sessions elements must have at least 1 characters", at: c.codingPath + [CodingKeys.foregroundSessions]) }
            }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.active, forKey: .active)
        try c.encodePatch(self.foregroundSession, forKey: .foregroundSession)
        try c.encodeIfPresent(self.foregroundSessions, forKey: .foregroundSessions)
    }
}

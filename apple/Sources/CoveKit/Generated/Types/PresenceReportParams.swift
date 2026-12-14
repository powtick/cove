// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PresenceReportParams: Codable, Hashable, Sendable {
    public var active: Bool
    public var foregroundSession: Patch<String>

    public init(active: Bool, foregroundSession: Patch<String> = .absent) {
        self.active = active
        self.foregroundSession = foregroundSession
    }

    private enum CodingKeys: String, CodingKey {
        case active
        case foregroundSession = "foreground_session"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.active = try c.decode(Bool.self, forKey: .active)
        self.foregroundSession = try c.decodePatch(String.self, forKey: .foregroundSession)
        if case .value(let v) = self.foregroundSession {
            if v.utf16.count < 1 { throw schemaViolation("foreground_session must have at least 1 characters", at: c.codingPath + [CodingKeys.foregroundSession]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.active, forKey: .active)
        try c.encodePatch(self.foregroundSession, forKey: .foregroundSession)
    }
}

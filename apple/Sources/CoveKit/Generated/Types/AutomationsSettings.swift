// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Domain setting `automations`.
public struct AutomationsSettings: Codable, Hashable, Sendable {
    /// No scheduled task runs by itself. Each task keeps its own paused state, and running one now
    /// still works.
    public var paused: Bool

    public init(paused: Bool) {
        self.paused = paused
    }

    private enum CodingKeys: String, CodingKey {
        case paused
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.paused = try c.decode(Bool.self, forKey: .paused)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.paused, forKey: .paused)
    }
}

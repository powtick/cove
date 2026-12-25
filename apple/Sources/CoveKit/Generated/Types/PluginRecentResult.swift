// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginRecentResult: Codable, Hashable, Sendable {
    public var events: [PluginEvent]

    public init(events: [PluginEvent]) {
        self.events = events
    }

    private enum CodingKeys: String, CodingKey {
        case events
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.events = try c.decode([PluginEvent].self, forKey: .events)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.events, forKey: .events)
    }
}

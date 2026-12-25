// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginSendTestResult: Codable, Hashable, Sendable {
    public var event: PluginEvent

    public init(event: PluginEvent) {
        self.event = event
    }

    private enum CodingKeys: String, CodingKey {
        case event
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.event = try c.decode(PluginEvent.self, forKey: .event)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.event, forKey: .event)
    }
}

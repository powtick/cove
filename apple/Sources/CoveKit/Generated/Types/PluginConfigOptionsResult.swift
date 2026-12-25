// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginConfigOptionsResult: Codable, Hashable, Sendable {
    public var options: [PluginOption]

    public init(options: [PluginOption]) {
        self.options = options
    }

    private enum CodingKeys: String, CodingKey {
        case options
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.options = try c.decode([PluginOption].self, forKey: .options)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.options, forKey: .options)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginIconParams: Codable, Hashable, Sendable {
    public var icon: String

    public init(icon: String) {
        self.icon = icon
    }

    private enum CodingKeys: String, CodingKey {
        case icon
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.icon = try c.decode(String.self, forKey: .icon)
        if self.icon.utf16.count < 1 { throw schemaViolation("icon must have at least 1 characters", at: c.codingPath + [CodingKeys.icon]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.icon, forKey: .icon)
    }
}

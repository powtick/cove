// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginIconResult: Codable, Hashable, Sendable {
    /// Base64.
    public var png: String

    public init(png: String) {
        self.png = png
    }

    private enum CodingKeys: String, CodingKey {
        case png
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.png = try c.decode(String.self, forKey: .png)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.png, forKey: .png)
    }
}

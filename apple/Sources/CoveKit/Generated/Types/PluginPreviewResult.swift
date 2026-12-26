// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginPreviewResult: Codable, Hashable, Sendable {
    /// The same `ref`, to install from.
    public var package: String
    public var offers: [PluginOffer]

    public init(package: String, offers: [PluginOffer]) {
        self.package = package
        self.offers = offers
    }

    private enum CodingKeys: String, CodingKey {
        case package
        case offers
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.package = try c.decode(String.self, forKey: .package)
        self.offers = try c.decode([PluginOffer].self, forKey: .offers)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.package, forKey: .package)
        try c.encode(self.offers, forKey: .offers)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DomainSetLogoParams: Codable, Hashable, Sendable {
    /// The logo's content (`GET /files/{ref}`): a square picture clients draw as a circle.
    public var logo: String?

    public init(logo: String? = nil) {
        self.logo = logo
    }

    private enum CodingKeys: String, CodingKey {
        case logo
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.logo = try c.decodeIfPresent(String.self, forKey: .logo)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.logo, forKey: .logo)
    }
}

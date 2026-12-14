// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProviderCreateResult: Codable, Hashable, Sendable {
    public var provider: Provider

    public init(provider: Provider) {
        self.provider = provider
    }

    private enum CodingKeys: String, CodingKey {
        case provider
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.provider = try c.decode(Provider.self, forKey: .provider)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.provider, forKey: .provider)
    }
}

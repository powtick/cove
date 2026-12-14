// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProviderRemoveParams: Codable, Hashable, Sendable {
    public var provider: String

    public init(provider: String) {
        self.provider = provider
    }

    private enum CodingKeys: String, CodingKey {
        case provider
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.provider = try c.decode(String.self, forKey: .provider)
        if self.provider.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.provider, forKey: .provider)
    }
}

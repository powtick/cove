// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelCreateResult: Codable, Hashable, Sendable {
    public var model: ProviderModel

    public init(model: ProviderModel) {
        self.model = model
    }

    private enum CodingKeys: String, CodingKey {
        case model
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.model = try c.decode(ProviderModel.self, forKey: .model)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.model, forKey: .model)
    }
}

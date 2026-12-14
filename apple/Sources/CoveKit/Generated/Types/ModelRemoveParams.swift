// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelRemoveParams: Codable, Hashable, Sendable {
    public var model: String

    public init(model: String) {
        self.model = model
    }

    private enum CodingKeys: String, CodingKey {
        case model
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.model = try c.decode(String.self, forKey: .model)
        if self.model.utf16.count < 1 { throw schemaViolation("model must have at least 1 characters", at: c.codingPath + [CodingKeys.model]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.model, forKey: .model)
    }
}

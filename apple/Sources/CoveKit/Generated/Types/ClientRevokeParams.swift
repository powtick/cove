// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ClientRevokeParams: Codable, Hashable, Sendable {
    public var client: String

    public init(client: String) {
        self.client = client
    }

    private enum CodingKeys: String, CodingKey {
        case client
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.client = try c.decode(String.self, forKey: .client)
        if self.client.utf16.count < 1 { throw schemaViolation("client must have at least 1 characters", at: c.codingPath + [CodingKeys.client]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.client, forKey: .client)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PostAuthPairRequest: Codable, Hashable, Sendable {
    /// The one-time pairing code from the link.
    public var code: String
    public var client: CoveClientInfo

    public init(code: String, client: CoveClientInfo) {
        self.code = code
        self.client = client
    }

    private enum CodingKeys: String, CodingKey {
        case code
        case client
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.code = try c.decode(String.self, forKey: .code)
        self.client = try c.decode(CoveClientInfo.self, forKey: .client)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.code, forKey: .code)
        try c.encode(self.client, forKey: .client)
    }
}

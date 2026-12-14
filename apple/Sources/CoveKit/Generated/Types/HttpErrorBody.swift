// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct HttpErrorBody: Codable, Hashable, Sendable {
    public var error: CoveErrorData

    public init(error: CoveErrorData) {
        self.error = error
    }

    private enum CodingKeys: String, CodingKey {
        case error
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.error = try c.decode(CoveErrorData.self, forKey: .error)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.error, forKey: .error)
    }
}

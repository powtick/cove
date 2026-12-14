// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct UpdateStartResult: Codable, Hashable, Sendable {
    public var round: UpdateRound

    public init(round: UpdateRound) {
        self.round = round
    }

    private enum CodingKeys: String, CodingKey {
        case round
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.round = try c.decode(UpdateRound.self, forKey: .round)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.round, forKey: .round)
    }
}

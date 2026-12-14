// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProfileUpdateResult: Codable, Hashable, Sendable {
    public var profile: CoveProfile

    public init(profile: CoveProfile) {
        self.profile = profile
    }

    private enum CodingKeys: String, CodingKey {
        case profile
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.profile = try c.decode(CoveProfile.self, forKey: .profile)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.profile, forKey: .profile)
    }
}

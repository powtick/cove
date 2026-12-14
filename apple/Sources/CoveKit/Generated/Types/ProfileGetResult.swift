// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProfileGetResult: Codable, Hashable, Sendable {
    public var profile: CoveProfile
    public var avatarMaxBytes: Int

    public init(profile: CoveProfile, avatarMaxBytes: Int) {
        self.profile = profile
        self.avatarMaxBytes = avatarMaxBytes
    }

    private enum CodingKeys: String, CodingKey {
        case profile
        case avatarMaxBytes = "avatar_max_bytes"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.profile = try c.decode(CoveProfile.self, forKey: .profile)
        self.avatarMaxBytes = try c.decode(Int.self, forKey: .avatarMaxBytes)
        if self.avatarMaxBytes <= 0 { throw schemaViolation("avatar_max_bytes must be more than 0", at: c.codingPath + [CodingKeys.avatarMaxBytes]) }
        if self.avatarMaxBytes > 9007199254740991 { throw schemaViolation("avatar_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.avatarMaxBytes]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.profile, forKey: .profile)
        try c.encode(self.avatarMaxBytes, forKey: .avatarMaxBytes)
    }
}

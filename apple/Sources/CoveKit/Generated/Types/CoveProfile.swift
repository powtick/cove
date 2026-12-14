// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct CoveProfile: Codable, Hashable, Sendable {
    public var name: String
    public var avatar: String?

    public init(name: String, avatar: String? = nil) {
        self.name = name
        self.avatar = avatar
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case avatar
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.avatar, forKey: .avatar)
    }
}

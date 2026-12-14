// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum ProfileUpdateParams: Codable, Hashable, Sendable {
    case name(String)
    case avatar(ProfileUpdateParams.Avatar)
    /// A `field` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `field` of this value.
    public var field: String {
        switch self {
        case .name: return "name"
        case .avatar: return "avatar"
        case .unknown(let value): return value["field"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("field"))
        if let known = try ProfileUpdateParams(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "name":
            let value = try c.decode(String.self, forKey: AnyCodingKey("name"))
            if value.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [AnyCodingKey("name")]) }
            self = .name(value)
        case "avatar":
            self = .avatar(try ProfileUpdateParams.Avatar(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .name(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("name", forKey: AnyCodingKey("field"))
            try c.encode(value, forKey: AnyCodingKey("name"))
        case .avatar(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Avatar: Codable, Hashable, Sendable {
        public var avatar: String?

        public init(avatar: String? = nil) {
            self.avatar = avatar
        }

        private enum CodingKeys: String, CodingKey {
            case avatar
            case _tag = "field"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("avatar", forKey: ._tag)
            try c.encodeIfPresent(self.avatar, forKey: .avatar)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct UnknownTaskTrigger: Codable, Hashable, Sendable {
    public var kind: String
    /// Members this version does not know, kept verbatim.
    public var extra: [String: JSONValue]

    public init(kind: String, extra: [String: JSONValue] = [:]) {
        self.kind = kind
        self.extra = extra
    }

    private enum CodingKeys: String, CodingKey {
        case kind
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.kind = try c.decode(String.self, forKey: .kind)
        let all = try decoder.container(keyedBy: AnyCodingKey.self)
        var extra: [String: JSONValue] = [:]
        for key in all.allKeys where !["kind"].contains(key.stringValue) {
            extra[key.stringValue] = try all.decode(JSONValue.self, forKey: key)
        }
        self.extra = extra
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: AnyCodingKey.self)
        try c.encode(self.kind, forKey: AnyCodingKey("kind"))
        for (key, value) in extra where !["kind"].contains(key) {
            try c.encode(value, forKey: AnyCodingKey(key))
        }
    }
}

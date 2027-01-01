// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginCardOption: Codable, Hashable, Sendable {
    public var id: String
    public var label: String
    public var detail: String?
    public var recommended: Bool?

    public init(id: String, label: String, detail: String? = nil, recommended: Bool? = nil) {
        self.id = id
        self.label = label
        self.detail = detail
        self.recommended = recommended
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case label
        case detail
        case recommended
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.label = try c.decode(String.self, forKey: .label)
        self.detail = try c.decodeIfPresent(String.self, forKey: .detail)
        self.recommended = try c.decodeIfPresent(Bool.self, forKey: .recommended)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.id.utf16.count > 128 { throw schemaViolation("id must have at most 128 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.label.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
        if let v = self.detail {
            if v.utf16.count > 8192 { throw schemaViolation("detail must have at most 8192 characters", at: c.codingPath + [CodingKeys.detail]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.label, forKey: .label)
        try c.encodeIfPresent(self.detail, forKey: .detail)
        try c.encodeIfPresent(self.recommended, forKey: .recommended)
    }
}

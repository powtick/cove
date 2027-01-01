// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct CardField: Codable, Hashable, Sendable {
    public var label: String
    public var value: String
    public var before: String?
    public var format: CardField.Format?

    public init(label: String, value: String, before: String? = nil, format: CardField.Format? = nil) {
        self.label = label
        self.value = value
        self.before = before
        self.format = format
    }

    private enum CodingKeys: String, CodingKey {
        case label
        case value
        case before
        case format
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.label = try c.decode(String.self, forKey: .label)
        self.value = try c.decode(String.self, forKey: .value)
        self.before = try c.decodeIfPresent(String.self, forKey: .before)
        self.format = try c.decodeIfPresent(CardField.Format.self, forKey: .format)
        if self.label.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
        if self.value.utf16.count > 8192 { throw schemaViolation("value must have at most 8192 characters", at: c.codingPath + [CodingKeys.value]) }
        if let v = self.before {
            if v.utf16.count > 8192 { throw schemaViolation("before must have at most 8192 characters", at: c.codingPath + [CodingKeys.before]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.label, forKey: .label)
        try c.encode(self.value, forKey: .value)
        try c.encodeIfPresent(self.before, forKey: .before)
        try c.encodeIfPresent(self.format, forKey: .format)
    }

    public enum Format: String, Codable, Hashable, Sendable, CaseIterable {
        case text
        case code
        case time
    }
}

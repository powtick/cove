// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLoginField: Codable, Hashable, Sendable {
    public var key: String
    public var label: String
    /// `password` is hidden while typing. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public var type: PluginLoginField.FieldType?
    public var required: Bool?

    public init(key: String, label: String, type: PluginLoginField.FieldType? = nil, required: Bool? = nil) {
        self.key = key
        self.label = label
        self.type = type
        self.required = required
    }

    private enum CodingKeys: String, CodingKey {
        case key
        case label
        case type
        case required
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.key = try c.decode(String.self, forKey: .key)
        self.label = try c.decode(String.self, forKey: .label)
        self.type = try c.decodeIfPresent(PluginLoginField.FieldType.self, forKey: .type)
        self.required = try c.decodeIfPresent(Bool.self, forKey: .required)
        if self.key.utf16.count > 30 { throw schemaViolation("key must have at most 30 characters", at: c.codingPath + [CodingKeys.key]) }
        if self.label.utf16.count < 1 { throw schemaViolation("label must have at least 1 characters", at: c.codingPath + [CodingKeys.label]) }
        if self.label.utf16.count > 200 { throw schemaViolation("label must have at most 200 characters", at: c.codingPath + [CodingKeys.label]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.key, forKey: .key)
        try c.encode(self.label, forKey: .label)
        try c.encodeIfPresent(self.type, forKey: .type)
        try c.encodeIfPresent(self.required, forKey: .required)
    }

    /// `password` is hidden while typing. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public struct FieldType: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
        public var rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public init(stringLiteral value: String) {
            self.rawValue = value
        }

        public init(from decoder: any Decoder) throws {
            self.rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(rawValue)
        }

        public var description: String { rawValue }

        /// `text`
        public static let text = FieldType(rawValue: "text")
        /// `password`
        public static let password = FieldType(rawValue: "password")

        /// The values this version knows.
        public static let knownValues: [FieldType] = [.text, .password]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

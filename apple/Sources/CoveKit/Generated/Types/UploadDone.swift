// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct UploadDone: Codable, Hashable, Sendable {
    public var ref: String
    /// What the hub found the bytes to be. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public var kind: UploadDone.Kind
    public var mime: String
    public var size: Int
    public var name: String

    public init(ref: String, kind: UploadDone.Kind, mime: String, size: Int, name: String) {
        self.ref = ref
        self.kind = kind
        self.mime = mime
        self.size = size
        self.name = name
    }

    private enum CodingKeys: String, CodingKey {
        case ref
        case kind
        case mime
        case size
        case name
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ref = try c.decode(String.self, forKey: .ref)
        self.kind = try c.decode(UploadDone.Kind.self, forKey: .kind)
        self.mime = try c.decode(String.self, forKey: .mime)
        self.size = try c.decode(Int.self, forKey: .size)
        self.name = try c.decode(String.self, forKey: .name)
        if self.ref.utf16.count < 1 { throw schemaViolation("ref must have at least 1 characters", at: c.codingPath + [CodingKeys.ref]) }
        if self.size < 0 { throw schemaViolation("size must be at least 0", at: c.codingPath + [CodingKeys.size]) }
        if self.size > 9007199254740991 { throw schemaViolation("size must be at most 9007199254740991", at: c.codingPath + [CodingKeys.size]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.ref, forKey: .ref)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.mime, forKey: .mime)
        try c.encode(self.size, forKey: .size)
        try c.encode(self.name, forKey: .name)
    }

    /// What the hub found the bytes to be. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public struct Kind: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `image`
        public static let image = Kind(rawValue: "image")
        /// `file`
        public static let file = Kind(rawValue: "file")

        /// The values this version knows.
        public static let knownValues: [Kind] = [.image, .file]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

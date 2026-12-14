// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct AgentLoginHintedParams: Codable, Hashable, Sendable {
    public var session: String
    /// What was seen. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
    public var kind: AgentLoginHintedParams.Kind
    public var url: String?
    public var code: String?

    public init(session: String, kind: AgentLoginHintedParams.Kind, url: String? = nil, code: String? = nil) {
        self.session = session
        self.kind = kind
        self.url = url
        self.code = code
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case kind
        case url
        case code
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.kind = try c.decode(AgentLoginHintedParams.Kind.self, forKey: .kind)
        self.url = try c.decodeIfPresent(String.self, forKey: .url)
        self.code = try c.decodeIfPresent(String.self, forKey: .code)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.kind, forKey: .kind)
        try c.encodeIfPresent(self.url, forKey: .url)
        try c.encodeIfPresent(self.code, forKey: .code)
    }

    /// What was seen. Open enum: unknown values must be accepted and kept. Values starting with `_`
    /// are reserved for extensions.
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

        /// `url`
        public static let url = Kind(rawValue: "url")
        /// `device_code`
        public static let deviceCode = Kind(rawValue: "device_code")

        /// The values this version knows.
        public static let knownValues: [Kind] = [.url, .deviceCode]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

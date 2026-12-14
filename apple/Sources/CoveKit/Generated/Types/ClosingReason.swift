// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Why the hub closes the connection. Open enum: unknown values must be accepted and kept. Values
/// starting with `_` are reserved for extensions.
public struct ClosingReason: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

    /// `credential_revoked`
    public static let credentialRevoked = ClosingReason(rawValue: "credential_revoked")
    /// `hub_restarting`
    public static let hubRestarting = ClosingReason(rawValue: "hub_restarting")

    /// The values this version knows.
    public static let knownValues: [ClosingReason] = [.credentialRevoked, .hubRestarting]

    /// Whether this version knows the value.
    public var isKnown: Bool { Self.knownValues.contains(self) }
}

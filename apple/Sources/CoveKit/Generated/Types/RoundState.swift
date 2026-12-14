// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Where an update round is. Open enum: unknown values must be accepted and kept. Values starting
/// with `_` are reserved for extensions.
public struct RoundState: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

    /// `running`
    public static let running = RoundState(rawValue: "running")
    /// `done`
    public static let done = RoundState(rawValue: "done")
    /// `failed`
    public static let failed = RoundState(rawValue: "failed")

    /// The values this version knows.
    public static let knownValues: [RoundState] = [.running, .done, .failed]

    /// Whether this version knows the value.
    public var isKnown: Bool { Self.knownValues.contains(self) }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Where a request is: not yet sent to the node, sent, finished, failed, or sent and its result
/// lost (not replayed by itself). Open enum: unknown values must be accepted and kept. Values
/// starting with `_` are reserved for extensions.
public struct RequestState: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

    /// `pending`
    public static let pending = RequestState(rawValue: "pending")
    /// `dispatched`
    public static let dispatched = RequestState(rawValue: "dispatched")
    /// `done`
    public static let done = RequestState(rawValue: "done")
    /// `failed`
    public static let failed = RequestState(rawValue: "failed")
    /// `unknown`
    public static let unknown = RequestState(rawValue: "unknown")

    /// The values this version knows.
    public static let knownValues: [RequestState] = [.pending, .dispatched, .done, .failed, .unknown]

    /// Whether this version knows the value.
    public var isKnown: Bool { Self.knownValues.contains(self) }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Modules enabled on this hub. Open enum: unknown values must be accepted and kept. Values
/// starting with `_` are reserved for extensions.
public struct HubModule: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

    /// `push`
    public static let push = HubModule(rawValue: "push")
    /// `automations`
    public static let automations = HubModule(rawValue: "automations")
    /// `plugins`
    public static let plugins = HubModule(rawValue: "plugins")
    /// `topics`
    public static let topics = HubModule(rawValue: "topics")
    /// `inbox`
    public static let inbox = HubModule(rawValue: "inbox")
    /// `im`
    public static let im = HubModule(rawValue: "im")
    /// `backup`
    public static let backup = HubModule(rawValue: "backup")

    /// The values this version knows.
    public static let knownValues: [HubModule] = [.push, .automations, .plugins, .topics, .inbox, .im, .backup]

    /// Whether this version knows the value.
    public var isKnown: Bool { Self.knownValues.contains(self) }
}

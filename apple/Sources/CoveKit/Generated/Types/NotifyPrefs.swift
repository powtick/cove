// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Which notifications the caller wants; all on by default.
public struct NotifyPrefs: Codable, Hashable, Sendable {
    public var pending: Bool
    public var done: Bool
    public var error: Bool
    public var sound: Bool

    public init(pending: Bool, done: Bool, error: Bool, sound: Bool) {
        self.pending = pending
        self.done = done
        self.error = error
        self.sound = sound
    }

    private enum CodingKeys: String, CodingKey {
        case pending
        case done
        case error
        case sound
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.pending = try c.decode(Bool.self, forKey: .pending)
        self.done = try c.decode(Bool.self, forKey: .done)
        self.error = try c.decode(Bool.self, forKey: .error)
        self.sound = try c.decode(Bool.self, forKey: .sound)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.pending, forKey: .pending)
        try c.encode(self.done, forKey: .done)
        try c.encode(self.error, forKey: .error)
        try c.encode(self.sound, forKey: .sound)
    }
}

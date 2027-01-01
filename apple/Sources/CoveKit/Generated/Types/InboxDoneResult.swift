// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct InboxDoneResult: Codable, Hashable, Sendable {
    public var entry: InboxEntry
    /// Newer arrivals still listed under the original id.
    public var remaining: InboxEntry?

    public init(entry: InboxEntry, remaining: InboxEntry? = nil) {
        self.entry = entry
        self.remaining = remaining
    }

    private enum CodingKeys: String, CodingKey {
        case entry
        case remaining
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.entry = try c.decode(InboxEntry.self, forKey: .entry)
        self.remaining = try c.decodeIfPresent(InboxEntry.self, forKey: .remaining)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.entry, forKey: .entry)
        try c.encodeIfPresent(self.remaining, forKey: .remaining)
    }
}

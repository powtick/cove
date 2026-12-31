// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct InboxRestoreResult: Codable, Hashable, Sendable {
    public var entry: InboxEntry

    public init(entry: InboxEntry) {
        self.entry = entry
    }

    private enum CodingKeys: String, CodingKey {
        case entry
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.entry = try c.decode(InboxEntry.self, forKey: .entry)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.entry, forKey: .entry)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct WorktreeListResult: Codable, Hashable, Sendable {
    public var items: [CoveWorkspace]
    /// Opaque; absent on the last page.
    public var next: String?
    public var cursor: Cursor

    public init(items: [CoveWorkspace], next: String? = nil, cursor: Cursor) {
        self.items = items
        self.next = next
        self.cursor = cursor
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case cursor
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([CoveWorkspace].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
        try c.encode(self.cursor, forKey: .cursor)
    }
}

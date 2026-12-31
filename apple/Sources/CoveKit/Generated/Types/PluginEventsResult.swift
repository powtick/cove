// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginEventsResult: Codable, Hashable, Sendable {
    public var items: [PluginEvent]
    /// Opaque; absent on the last page.
    public var next: String?
    public var cursor: Cursor
    /// Matching events before pagination.
    public var total: Int?
    /// Latest names by source id for this type.
    public var sources: [PluginAccount]?
    /// For a single event, the last session used for this source and key.
    public var previous: String?

    public init(
        items: [PluginEvent],
        next: String? = nil,
        cursor: Cursor,
        total: Int? = nil,
        sources: [PluginAccount]? = nil,
        previous: String? = nil
    ) {
        self.items = items
        self.next = next
        self.cursor = cursor
        self.total = total
        self.sources = sources
        self.previous = previous
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case cursor
        case total
        case sources
        case previous
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([PluginEvent].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
        self.total = try c.decodeIfPresent(Int.self, forKey: .total)
        self.sources = try c.decodeIfPresent([PluginAccount].self, forKey: .sources)
        self.previous = try c.decodeIfPresent(String.self, forKey: .previous)
        if let v = self.total {
            if v < 0 { throw schemaViolation("total must be at least 0", at: c.codingPath + [CodingKeys.total]) }
            if v > 9007199254740991 { throw schemaViolation("total must be at most 9007199254740991", at: c.codingPath + [CodingKeys.total]) }
        }
        if let v = self.previous {
            if v.utf16.count < 1 { throw schemaViolation("previous must have at least 1 characters", at: c.codingPath + [CodingKeys.previous]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
        try c.encode(self.cursor, forKey: .cursor)
        try c.encodeIfPresent(self.total, forKey: .total)
        try c.encodeIfPresent(self.sources, forKey: .sources)
        try c.encodeIfPresent(self.previous, forKey: .previous)
    }
}

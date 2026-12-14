// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionEventsResult: Codable, Hashable, Sendable {
    public var items: [JSONObject]
    public var cursor: Cursor
    public var reset: Bool
    public var more: Bool

    public init(items: [JSONObject], cursor: Cursor, reset: Bool, more: Bool) {
        self.items = items
        self.cursor = cursor
        self.reset = reset
        self.more = more
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case cursor
        case reset
        case more
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([JSONObject].self, forKey: .items)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
        self.reset = try c.decode(Bool.self, forKey: .reset)
        self.more = try c.decode(Bool.self, forKey: .more)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encode(self.cursor, forKey: .cursor)
        try c.encode(self.reset, forKey: .reset)
        try c.encode(self.more, forKey: .more)
    }
}

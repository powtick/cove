// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionTaskOutputResult: Codable, Hashable, Sendable {
    public var items: [String]
    /// Opaque; absent on the last page.
    public var next: String?

    public init(items: [String], next: String? = nil) {
        self.items = items
        self.next = next
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([String].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        for e0 in self.items {
            if e0.utf16.count > 65536 { throw schemaViolation("items elements must have at most 65536 characters", at: c.codingPath + [CodingKeys.items]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
    }
}

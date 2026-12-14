// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelMenuResult: Codable, Hashable, Sendable {
    public var items: [MenuModel]
    /// Opaque; absent on the last page.
    public var next: String?
    public var provider: String?
    public var name: String?

    public init(items: [MenuModel], next: String? = nil, provider: String?, name: String?) {
        self.items = items
        self.next = next
        self.provider = provider
        self.name = name
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case provider
        case name
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([MenuModel].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.provider = try c.decodeNullable(String.self, forKey: .provider)
        self.name = try c.decodeNullable(String.self, forKey: .name)
        if let v = self.provider {
            if v.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
        try c.encodeNullable(self.provider, forKey: .provider)
        try c.encodeNullable(self.name, forKey: .name)
    }
}

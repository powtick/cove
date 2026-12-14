// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionOpsResult: Codable, Hashable, Sendable {
    public var items: [SessionOpsResult.ItemResult]
    /// Opaque; absent on the last page.
    public var next: String?

    public init(items: [SessionOpsResult.ItemResult], next: String? = nil) {
        self.items = items
        self.next = next
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([SessionOpsResult.ItemResult].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        public var id: String
        /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
        public var at: Timestamp
        public var actor: CoveActor
        public var method: String

        public init(id: String, at: Timestamp, actor: CoveActor, method: String) {
            self.id = id
            self.at = at
            self.actor = actor
            self.method = method
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case at
            case actor
            case method
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.at = try c.decode(Timestamp.self, forKey: .at)
            self.actor = try c.decode(CoveActor.self, forKey: .actor)
            self.method = try c.decode(String.self, forKey: .method)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.at, forKey: .at)
            try c.encode(self.actor, forKey: .actor)
            try c.encode(self.method, forKey: .method)
        }
    }
}

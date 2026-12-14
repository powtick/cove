// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionMonitorEventsResult: Codable, Hashable, Sendable {
    public var items: [SessionMonitorEventsResult.ItemResult]
    /// Opaque; absent on the last page.
    public var next: String?

    public init(items: [SessionMonitorEventsResult.ItemResult], next: String? = nil) {
        self.items = items
        self.next = next
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([SessionMonitorEventsResult.ItemResult].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        public var id: String?
        public var seq: Int?
        /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
        public var at: Timestamp?
        public var text: String

        public init(id: String? = nil, seq: Int? = nil, at: Timestamp? = nil, text: String) {
            self.id = id
            self.seq = seq
            self.at = at
            self.text = text
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case seq
            case at
            case text
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decodeIfPresent(String.self, forKey: .id)
            self.seq = try c.decodeIfPresent(Int.self, forKey: .seq)
            self.at = try c.decodeIfPresent(Timestamp.self, forKey: .at)
            self.text = try c.decode(String.self, forKey: .text)
            if let v = self.id {
                if v.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
            }
            if let v = self.seq {
                if v <= 0 { throw schemaViolation("seq must be more than 0", at: c.codingPath + [CodingKeys.seq]) }
                if v > 9007199254740991 { throw schemaViolation("seq must be at most 9007199254740991", at: c.codingPath + [CodingKeys.seq]) }
            }
            if self.text.utf16.count > 4096 { throw schemaViolation("text must have at most 4096 characters", at: c.codingPath + [CodingKeys.text]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.id, forKey: .id)
            try c.encodeIfPresent(self.seq, forKey: .seq)
            try c.encodeIfPresent(self.at, forKey: .at)
            try c.encode(self.text, forKey: .text)
        }
    }
}

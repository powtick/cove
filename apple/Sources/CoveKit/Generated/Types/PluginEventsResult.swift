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
    /// Available choices and last usable destination for a single event.
    public var destinations: PluginEventsResult.Destinations?
    /// For a single Inbox event, the group size through this event.
    public var entryCount: Int?
    /// Last completed manual input for this event. Pass it as again for another hand-off.
    public var deliveryID: String?
    /// For a single event, the last session used for this source and key.
    public var previous: String?

    public init(
        items: [PluginEvent],
        next: String? = nil,
        cursor: Cursor,
        total: Int? = nil,
        sources: [PluginAccount]? = nil,
        destinations: PluginEventsResult.Destinations? = nil,
        entryCount: Int? = nil,
        deliveryID: String? = nil,
        previous: String? = nil
    ) {
        self.items = items
        self.next = next
        self.cursor = cursor
        self.total = total
        self.sources = sources
        self.destinations = destinations
        self.entryCount = entryCount
        self.deliveryID = deliveryID
        self.previous = previous
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case cursor
        case total
        case sources
        case destinations
        case entryCount = "entry_count"
        case deliveryID = "delivery_id"
        case previous
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([PluginEvent].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
        self.total = try c.decodeIfPresent(Int.self, forKey: .total)
        self.sources = try c.decodeIfPresent([PluginAccount].self, forKey: .sources)
        self.destinations = try c.decodeIfPresent(PluginEventsResult.Destinations.self, forKey: .destinations)
        self.entryCount = try c.decodeIfPresent(Int.self, forKey: .entryCount)
        self.deliveryID = try c.decodeIfPresent(String.self, forKey: .deliveryID)
        self.previous = try c.decodeIfPresent(String.self, forKey: .previous)
        if let v = self.total {
            if v < 0 { throw schemaViolation("total must be at least 0", at: c.codingPath + [CodingKeys.total]) }
            if v > 9007199254740991 { throw schemaViolation("total must be at most 9007199254740991", at: c.codingPath + [CodingKeys.total]) }
        }
        if let v = self.entryCount {
            if v < 0 { throw schemaViolation("entry_count must be at least 0", at: c.codingPath + [CodingKeys.entryCount]) }
            if v > 9007199254740991 { throw schemaViolation("entry_count must be at most 9007199254740991", at: c.codingPath + [CodingKeys.entryCount]) }
        }
        if let v = self.deliveryID {
            if v.utf16.count < 1 { throw schemaViolation("delivery_id must have at least 1 characters", at: c.codingPath + [CodingKeys.deliveryID]) }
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
        try c.encodeIfPresent(self.destinations, forKey: .destinations)
        try c.encodeIfPresent(self.entryCount, forKey: .entryCount)
        try c.encodeIfPresent(self.deliveryID, forKey: .deliveryID)
        try c.encodeIfPresent(self.previous, forKey: .previous)
    }

    /// Available choices and last usable destination for a single event.
    public struct Destinations: Codable, Hashable, Sendable {
        public var hasSessions: Bool
        public var hasTopics: Bool
        public var previous: PluginEventsResult.Destinations.Previous?

        public init(hasSessions: Bool, hasTopics: Bool, previous: PluginEventsResult.Destinations.Previous?) {
            self.hasSessions = hasSessions
            self.hasTopics = hasTopics
            self.previous = previous
        }

        private enum CodingKeys: String, CodingKey {
            case hasSessions = "has_sessions"
            case hasTopics = "has_topics"
            case previous
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.hasSessions = try c.decode(Bool.self, forKey: .hasSessions)
            self.hasTopics = try c.decode(Bool.self, forKey: .hasTopics)
            self.previous = try c.decodeNullable(PluginEventsResult.Destinations.Previous.self, forKey: .previous)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.hasSessions, forKey: .hasSessions)
            try c.encode(self.hasTopics, forKey: .hasTopics)
            try c.encodeNullable(self.previous, forKey: .previous)
        }

        public struct Previous: Codable, Hashable, Sendable {
            public var kind: PluginEventsResult.Destinations.Previous.Kind
            public var id: String
            public var title: String
            public var agent: String?
            public var device: String?
            public var repo: String?
            public var lead: String?

            public init(
                kind: PluginEventsResult.Destinations.Previous.Kind,
                id: String,
                title: String,
                agent: String? = nil,
                device: String? = nil,
                repo: String? = nil,
                lead: String? = nil
            ) {
                self.kind = kind
                self.id = id
                self.title = title
                self.agent = agent
                self.device = device
                self.repo = repo
                self.lead = lead
            }

            private enum CodingKeys: String, CodingKey {
                case kind
                case id
                case title
                case agent
                case device
                case repo
                case lead
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.kind = try c.decode(PluginEventsResult.Destinations.Previous.Kind.self, forKey: .kind)
                self.id = try c.decode(String.self, forKey: .id)
                self.title = try c.decode(String.self, forKey: .title)
                self.agent = try c.decodeIfPresent(String.self, forKey: .agent)
                self.device = try c.decodeIfPresent(String.self, forKey: .device)
                self.repo = try c.decodeIfPresent(String.self, forKey: .repo)
                self.lead = try c.decodeIfPresent(String.self, forKey: .lead)
                if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
                if let v = self.agent {
                    if v.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
                }
                if let v = self.lead {
                    if v.utf16.count < 1 { throw schemaViolation("lead must have at least 1 characters", at: c.codingPath + [CodingKeys.lead]) }
                }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.kind, forKey: .kind)
                try c.encode(self.id, forKey: .id)
                try c.encode(self.title, forKey: .title)
                try c.encodeIfPresent(self.agent, forKey: .agent)
                try c.encodeIfPresent(self.device, forKey: .device)
                try c.encodeIfPresent(self.repo, forKey: .repo)
                try c.encodeIfPresent(self.lead, forKey: .lead)
            }

            public enum Kind: String, Codable, Hashable, Sendable, CaseIterable {
                case session
                case topic
            }
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginEventsParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var type: String?
    public var entry: String?
    /// Include only events through this card snapshot, before paging.
    public var through: String?
    public var event: String?
    public var source: String?
    public var key: String?
    public var withSources: Bool?
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?

    public init(
        plugin: String,
        account: String? = nil,
        type: String? = nil,
        entry: String? = nil,
        through: String? = nil,
        event: String? = nil,
        source: String? = nil,
        key: String? = nil,
        withSources: Bool? = nil,
        after: String? = nil,
        limit: Int? = nil
    ) {
        self.plugin = plugin
        self.account = account
        self.type = type
        self.entry = entry
        self.through = through
        self.event = event
        self.source = source
        self.key = key
        self.withSources = withSources
        self.after = after
        self.limit = limit
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case type
        case entry
        case through
        case event
        case source
        case key
        case withSources = "with_sources"
        case after
        case limit
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.type = try c.decodeIfPresent(String.self, forKey: .type)
        self.entry = try c.decodeIfPresent(String.self, forKey: .entry)
        self.through = try c.decodeIfPresent(String.self, forKey: .through)
        self.event = try c.decodeIfPresent(String.self, forKey: .event)
        self.source = try c.decodeIfPresent(String.self, forKey: .source)
        self.key = try c.decodeIfPresent(String.self, forKey: .key)
        self.withSources = try c.decodeIfPresent(Bool.self, forKey: .withSources)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if let v = self.type {
            if v.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
        }
        if let v = self.entry {
            if v.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
        }
        if let v = self.through {
            if v.utf16.count < 1 { throw schemaViolation("through must have at least 1 characters", at: c.codingPath + [CodingKeys.through]) }
        }
        if let v = self.event {
            if v.utf16.count < 1 { throw schemaViolation("event must have at least 1 characters", at: c.codingPath + [CodingKeys.event]) }
        }
        if let v = self.source {
            if v.utf16.count < 1 { throw schemaViolation("source must have at least 1 characters", at: c.codingPath + [CodingKeys.source]) }
        }
        if let v = self.key {
            if v.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
        }
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.type, forKey: .type)
        try c.encodeIfPresent(self.entry, forKey: .entry)
        try c.encodeIfPresent(self.through, forKey: .through)
        try c.encodeIfPresent(self.event, forKey: .event)
        try c.encodeIfPresent(self.source, forKey: .source)
        try c.encodeIfPresent(self.key, forKey: .key)
        try c.encodeIfPresent(self.withSources, forKey: .withSources)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginEvent: Codable, Hashable, Sendable {
    public var id: String
    /// Original event ID for the plugin’s tools. Use id for Cove operations.
    public var eventID: String?
    public var plugin: String
    public var account: PluginAccount?
    public var type: String
    /// When it happened.
    public var at: Timestamp
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var receivedAt: Timestamp
    public var source: PluginAccount?
    public var key: String?
    public var title: String
    public var summary: String?
    public var body: String?
    public var blocks: [CardBlock]?
    public var entry: String?
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int?
    /// The latest session which received the event.
    public var session: String?
    public var link: PluginLink?
    public var actor: PluginActor?
    public var test: Bool?

    public init(
        id: String,
        eventID: String? = nil,
        plugin: String,
        account: PluginAccount? = nil,
        type: String,
        at: Timestamp,
        receivedAt: Timestamp,
        source: PluginAccount? = nil,
        key: String? = nil,
        title: String,
        summary: String? = nil,
        body: String? = nil,
        blocks: [CardBlock]? = nil,
        entry: String? = nil,
        version: Int? = nil,
        session: String? = nil,
        link: PluginLink? = nil,
        actor: PluginActor? = nil,
        test: Bool? = nil
    ) {
        self.id = id
        self.eventID = eventID
        self.plugin = plugin
        self.account = account
        self.type = type
        self.at = at
        self.receivedAt = receivedAt
        self.source = source
        self.key = key
        self.title = title
        self.summary = summary
        self.body = body
        self.blocks = blocks
        self.entry = entry
        self.version = version
        self.session = session
        self.link = link
        self.actor = actor
        self.test = test
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case eventID = "event_id"
        case plugin
        case account
        case type
        case at
        case receivedAt = "received_at"
        case source
        case key
        case title
        case summary
        case body
        case blocks
        case entry
        case version
        case session
        case link
        case actor
        case test
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.eventID = try c.decodeIfPresent(String.self, forKey: .eventID)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(PluginAccount.self, forKey: .account)
        self.type = try c.decode(String.self, forKey: .type)
        self.at = try c.decode(Timestamp.self, forKey: .at)
        self.receivedAt = try c.decode(Timestamp.self, forKey: .receivedAt)
        self.source = try c.decodeIfPresent(PluginAccount.self, forKey: .source)
        self.key = try c.decodeIfPresent(String.self, forKey: .key)
        self.title = try c.decode(String.self, forKey: .title)
        self.summary = try c.decodeIfPresent(String.self, forKey: .summary)
        self.body = try c.decodeIfPresent(String.self, forKey: .body)
        self.blocks = try c.decodeIfPresent([CardBlock].self, forKey: .blocks)
        self.entry = try c.decodeIfPresent(String.self, forKey: .entry)
        self.version = try c.decodeIfPresent(Int.self, forKey: .version)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.link = try c.decodeIfPresent(PluginLink.self, forKey: .link)
        self.actor = try c.decodeIfPresent(PluginActor.self, forKey: .actor)
        self.test = try c.decodeIfPresent(Bool.self, forKey: .test)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if let v = self.eventID {
            if v.utf16.count < 1 { throw schemaViolation("event_id must have at least 1 characters", at: c.codingPath + [CodingKeys.eventID]) }
        }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.entry {
            if v.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
        }
        if let v = self.version {
            if v < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
            if v > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        }
        if let v = self.session {
            if v.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encodeIfPresent(self.eventID, forKey: .eventID)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.type, forKey: .type)
        try c.encode(self.at, forKey: .at)
        try c.encode(self.receivedAt, forKey: .receivedAt)
        try c.encodeIfPresent(self.source, forKey: .source)
        try c.encodeIfPresent(self.key, forKey: .key)
        try c.encode(self.title, forKey: .title)
        try c.encodeIfPresent(self.summary, forKey: .summary)
        try c.encodeIfPresent(self.body, forKey: .body)
        try c.encodeIfPresent(self.blocks, forKey: .blocks)
        try c.encodeIfPresent(self.entry, forKey: .entry)
        try c.encodeIfPresent(self.version, forKey: .version)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.link, forKey: .link)
        try c.encodeIfPresent(self.actor, forKey: .actor)
        try c.encodeIfPresent(self.test, forKey: .test)
    }
}

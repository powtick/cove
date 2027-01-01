// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginEventInput: Codable, Hashable, Sendable {
    /// The same for the same event however often it is sent.
    public var id: String
    /// Where to go on after this event.
    public var cursor: String?
    public var at: Timestamp
    public var type: String
    /// Without one the whole account is the source.
    public var source: PluginAccount?
    public var key: String?
    public var title: String
    public var summary: String?
    public var body: String?
    /// Optional read-only blocks. Invalid blocks fall back to the body.
    public var blocks: JSONValue?
    public var link: PluginLink?
    public var actor: PluginActor?

    public init(
        id: String,
        cursor: String? = nil,
        at: Timestamp,
        type: String,
        source: PluginAccount? = nil,
        key: String? = nil,
        title: String,
        summary: String? = nil,
        body: String? = nil,
        blocks: JSONValue? = nil,
        link: PluginLink? = nil,
        actor: PluginActor? = nil
    ) {
        self.id = id
        self.cursor = cursor
        self.at = at
        self.type = type
        self.source = source
        self.key = key
        self.title = title
        self.summary = summary
        self.body = body
        self.blocks = blocks
        self.link = link
        self.actor = actor
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case cursor
        case at
        case type
        case source
        case key
        case title
        case summary
        case body
        case blocks
        case link
        case actor
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.cursor = try c.decodeIfPresent(String.self, forKey: .cursor)
        self.at = try c.decode(Timestamp.self, forKey: .at)
        self.type = try c.decode(String.self, forKey: .type)
        self.source = try c.decodeIfPresent(PluginAccount.self, forKey: .source)
        self.key = try c.decodeIfPresent(String.self, forKey: .key)
        self.title = try c.decode(String.self, forKey: .title)
        self.summary = try c.decodeIfPresent(String.self, forKey: .summary)
        self.body = try c.decodeIfPresent(String.self, forKey: .body)
        self.blocks = try c.decodeJSONIfPresent(forKey: .blocks)
        self.link = try c.decodeIfPresent(PluginLink.self, forKey: .link)
        self.actor = try c.decodeIfPresent(PluginActor.self, forKey: .actor)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.type.utf16.count > 30 { throw schemaViolation("type must have at most 30 characters", at: c.codingPath + [CodingKeys.type]) }
        if let v = self.key {
            if v.utf16.count < 1 { throw schemaViolation("key must have at least 1 characters", at: c.codingPath + [CodingKeys.key]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encodeIfPresent(self.cursor, forKey: .cursor)
        try c.encode(self.at, forKey: .at)
        try c.encode(self.type, forKey: .type)
        try c.encodeIfPresent(self.source, forKey: .source)
        try c.encodeIfPresent(self.key, forKey: .key)
        try c.encode(self.title, forKey: .title)
        try c.encodeIfPresent(self.summary, forKey: .summary)
        try c.encodeIfPresent(self.body, forKey: .body)
        try c.encodeIfPresent(self.blocks, forKey: .blocks)
        try c.encodeIfPresent(self.link, forKey: .link)
        try c.encodeIfPresent(self.actor, forKey: .actor)
    }
}

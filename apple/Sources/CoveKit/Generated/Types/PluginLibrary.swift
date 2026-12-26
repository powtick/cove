// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLibrary: Codable, Hashable, Sendable {
    public var id: String
    public var url: String
    public var name: String
    /// The repository is one plugin, not a library: clients do not list it as one.
    public var single: Bool
    public var offers: [PluginOffer]
    /// Folders whose manifest cannot be used, and why.
    public var skipped: [PluginLibrary.Skipped]
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var checkedAt: Timestamp

    public init(
        id: String,
        url: String,
        name: String,
        single: Bool,
        offers: [PluginOffer],
        skipped: [PluginLibrary.Skipped],
        checkedAt: Timestamp
    ) {
        self.id = id
        self.url = url
        self.name = name
        self.single = single
        self.offers = offers
        self.skipped = skipped
        self.checkedAt = checkedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case url
        case name
        case single
        case offers
        case skipped
        case checkedAt = "checked_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.url = try c.decode(String.self, forKey: .url)
        self.name = try c.decode(String.self, forKey: .name)
        self.single = try c.decode(Bool.self, forKey: .single)
        self.offers = try c.decode([PluginOffer].self, forKey: .offers)
        self.skipped = try c.decode([PluginLibrary.Skipped].self, forKey: .skipped)
        self.checkedAt = try c.decode(Timestamp.self, forKey: .checkedAt)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.url, forKey: .url)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.single, forKey: .single)
        try c.encode(self.offers, forKey: .offers)
        try c.encode(self.skipped, forKey: .skipped)
        try c.encode(self.checkedAt, forKey: .checkedAt)
    }

    public struct Skipped: Codable, Hashable, Sendable {
        public var path: String
        public var reason: String

        public init(path: String, reason: String) {
            self.path = path
            self.reason = reason
        }

        private enum CodingKeys: String, CodingKey {
            case path
            case reason
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.path = try c.decode(String.self, forKey: .path)
            self.reason = try c.decode(String.self, forKey: .reason)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.path, forKey: .path)
            try c.encode(self.reason, forKey: .reason)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginUpdateParams: Codable, Hashable, Sendable {
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int
    /// By field key: a string (`text`, `select`), a boolean (`switch`) or a list of strings
    /// (`list`).
    public var settings: JSONObject?
    public var enabled: Bool?
    public var inbox: PluginUpdateParams.Inbox?

    public init(
        plugin: String,
        account: String? = nil,
        version: Int,
        settings: JSONObject? = nil,
        enabled: Bool? = nil,
        inbox: PluginUpdateParams.Inbox? = nil
    ) {
        self.plugin = plugin
        self.account = account
        self.version = version
        self.settings = settings
        self.enabled = enabled
        self.inbox = inbox
    }

    private enum CodingKeys: String, CodingKey {
        case plugin
        case account
        case version
        case settings
        case enabled
        case inbox
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.version = try c.decode(Int.self, forKey: .version)
        self.settings = try c.decodeIfPresent(JSONObject.self, forKey: .settings)
        self.enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled)
        self.inbox = try c.decodeIfPresent(PluginUpdateParams.Inbox.self, forKey: .inbox)
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.version, forKey: .version)
        try c.encodeIfPresent(self.settings, forKey: .settings)
        try c.encodeIfPresent(self.enabled, forKey: .enabled)
        try c.encodeIfPresent(self.inbox, forKey: .inbox)
    }

    public struct Inbox: Codable, Hashable, Sendable {
        public var type: String
        public var account: String?
        /// All sources if absent.
        public var sources: [PluginAccount]?
        public var enabled: Bool

        public init(type: String, account: String? = nil, sources: [PluginAccount]? = nil, enabled: Bool) {
            self.type = type
            self.account = account
            self.sources = sources
            self.enabled = enabled
        }

        private enum CodingKeys: String, CodingKey {
            case type
            case account
            case sources
            case enabled
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.type = try c.decode(String.self, forKey: .type)
            self.account = try c.decodeIfPresent(String.self, forKey: .account)
            self.sources = try c.decodeIfPresent([PluginAccount].self, forKey: .sources)
            self.enabled = try c.decode(Bool.self, forKey: .enabled)
            if self.type.utf16.count < 1 { throw schemaViolation("type must have at least 1 characters", at: c.codingPath + [CodingKeys.type]) }
            if let v = self.account {
                if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
            }
            if let v = self.sources {
                if v.count < 1 { throw schemaViolation("sources must have at least 1 elements", at: c.codingPath + [CodingKeys.sources]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.type, forKey: .type)
            try c.encodeIfPresent(self.account, forKey: .account)
            try c.encodeIfPresent(self.sources, forKey: .sources)
            try c.encode(self.enabled, forKey: .enabled)
        }
    }
}

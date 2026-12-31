// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginToolEntry: Codable, Hashable, Sendable {
    public var name: String
    public var title: String
    public var description: String
    /// `read` changes nothing outside; everything else, and nothing said, counts as a write. Open
    /// enum: unknown values must be accepted and kept. Values starting with `_` are reserved for
    /// extensions.
    public var access: PluginToolEntry.Access?
    public var choices: [String]?
    /// Each agent or CLI call needs a separate decision in the app.
    public var confirm: Bool?
    /// JSON Schema of the arguments, as in MCP.
    public var inputSchema: JSONObject
    public var plugin: String
    public var pluginKey: String
    public var pluginName: String
    /// When to use the plugin, in the words of its skill.
    public var pluginUse: String?
    public var account: String?

    public init(
        name: String,
        title: String,
        description: String,
        access: PluginToolEntry.Access? = nil,
        choices: [String]? = nil,
        confirm: Bool? = nil,
        inputSchema: JSONObject,
        plugin: String,
        pluginKey: String,
        pluginName: String,
        pluginUse: String? = nil,
        account: String? = nil
    ) {
        self.name = name
        self.title = title
        self.description = description
        self.access = access
        self.choices = choices
        self.confirm = confirm
        self.inputSchema = inputSchema
        self.plugin = plugin
        self.pluginKey = pluginKey
        self.pluginName = pluginName
        self.pluginUse = pluginUse
        self.account = account
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case title
        case description
        case access
        case choices
        case confirm
        case inputSchema = "input_schema"
        case plugin
        case pluginKey = "plugin_key"
        case pluginName = "plugin_name"
        case pluginUse = "plugin_use"
        case account
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.title = try c.decode(String.self, forKey: .title)
        self.description = try c.decode(String.self, forKey: .description)
        self.access = try c.decodeIfPresent(PluginToolEntry.Access.self, forKey: .access)
        self.choices = try c.decodeIfPresent([String].self, forKey: .choices)
        self.confirm = try c.decodeIfPresent(Bool.self, forKey: .confirm)
        self.inputSchema = try c.decode(JSONObject.self, forKey: .inputSchema)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.pluginKey = try c.decode(String.self, forKey: .pluginKey)
        self.pluginName = try c.decode(String.self, forKey: .pluginName)
        self.pluginUse = try c.decodeIfPresent(String.self, forKey: .pluginUse)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        if self.name.utf16.count > 30 { throw schemaViolation("name must have at most 30 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.title.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
        if self.title.utf16.count > 200 { throw schemaViolation("title must have at most 200 characters", at: c.codingPath + [CodingKeys.title]) }
        if self.description.utf16.count < 1 { throw schemaViolation("description must have at least 1 characters", at: c.codingPath + [CodingKeys.description]) }
        if let v = self.choices {
            if v.count > 64 { throw schemaViolation("choices must have at most 64 elements", at: c.codingPath + [CodingKeys.choices]) }
            for e0 in v {
                if e0.utf16.count < 1 { throw schemaViolation("choices elements must have at least 1 characters", at: c.codingPath + [CodingKeys.choices]) }
                if e0.utf16.count > 128 { throw schemaViolation("choices elements must have at most 128 characters", at: c.codingPath + [CodingKeys.choices]) }
            }
        }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if self.pluginKey.utf16.count > 20 { throw schemaViolation("plugin_key must have at most 20 characters", at: c.codingPath + [CodingKeys.pluginKey]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.title, forKey: .title)
        try c.encode(self.description, forKey: .description)
        try c.encodeIfPresent(self.access, forKey: .access)
        try c.encodeIfPresent(self.choices, forKey: .choices)
        try c.encodeIfPresent(self.confirm, forKey: .confirm)
        try c.encode(self.inputSchema, forKey: .inputSchema)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encode(self.pluginKey, forKey: .pluginKey)
        try c.encode(self.pluginName, forKey: .pluginName)
        try c.encodeIfPresent(self.pluginUse, forKey: .pluginUse)
        try c.encodeIfPresent(self.account, forKey: .account)
    }

    /// `read` changes nothing outside; everything else, and nothing said, counts as a write. Open
    /// enum: unknown values must be accepted and kept. Values starting with `_` are reserved for
    /// extensions.
    public struct Access: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
        public var rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public init(stringLiteral value: String) {
            self.rawValue = value
        }

        public init(from decoder: any Decoder) throws {
            self.rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(rawValue)
        }

        public var description: String { rawValue }

        /// `read`
        public static let read = Access(rawValue: "read")
        /// `write`
        public static let write = Access(rawValue: "write")

        /// The values this version knows.
        public static let knownValues: [Access] = [.read, .write]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

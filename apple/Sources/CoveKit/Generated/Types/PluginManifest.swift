// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginManifest: Codable, Hashable, Sendable {
    public var schema: Double
    public var id: String
    public var name: String
    public var description: String
    public var iconGround: String?
    /// A square PNG in the plugin's folder.
    public var icon: String?
    public var version: String
    /// The oldest hub it runs on.
    public var cove: String?
    /// The command, from the plugin's folder. `bun` is the one inside Cove.
    public var server: [String]
    public var runsOn: PluginManifest.RunsOn?
    /// A `SKILL.md` in the plugin's folder: when and how agents use its tools.
    public var skill: String?
    /// The addresses it uses, for people to read; Cove does not enforce them.
    public var hosts: [String]
    public var login: Bool
    public var config: [PluginConfigField]
    public var events: [PluginEventType]
    public var tools: [PluginTool]

    public init(
        schema: Double,
        id: String,
        name: String,
        description: String,
        iconGround: String? = nil,
        icon: String? = nil,
        version: String,
        cove: String? = nil,
        server: [String],
        runsOn: PluginManifest.RunsOn? = nil,
        skill: String? = nil,
        hosts: [String] = [],
        login: Bool = false,
        config: [PluginConfigField] = [],
        events: [PluginEventType] = [],
        tools: [PluginTool] = []
    ) {
        self.schema = schema
        self.id = id
        self.name = name
        self.description = description
        self.iconGround = iconGround
        self.icon = icon
        self.version = version
        self.cove = cove
        self.server = server
        self.runsOn = runsOn
        self.skill = skill
        self.hosts = hosts
        self.login = login
        self.config = config
        self.events = events
        self.tools = tools
    }

    private enum CodingKeys: String, CodingKey {
        case schema
        case id
        case name
        case description
        case iconGround = "icon_ground"
        case icon
        case version
        case cove
        case server
        case runsOn = "runs_on"
        case skill
        case hosts
        case login
        case config
        case events
        case tools
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.schema = try c.decode(Double.self, forKey: .schema)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.description = try c.decode(String.self, forKey: .description)
        self.iconGround = try c.decodeIfPresent(String.self, forKey: .iconGround)
        self.icon = try c.decodeIfPresent(String.self, forKey: .icon)
        self.version = try c.decode(String.self, forKey: .version)
        self.cove = try c.decodeIfPresent(String.self, forKey: .cove)
        self.server = try c.decode([String].self, forKey: .server)
        self.runsOn = try c.decodeIfPresent(PluginManifest.RunsOn.self, forKey: .runsOn)
        self.skill = try c.decodeIfPresent(String.self, forKey: .skill)
        self.hosts = try c.decodeIfPresent([String].self, forKey: .hosts) ?? []
        self.login = try c.decodeIfPresent(Bool.self, forKey: .login) ?? false
        self.config = try c.decodeIfPresent([PluginConfigField].self, forKey: .config) ?? []
        self.events = try c.decodeIfPresent([PluginEventType].self, forKey: .events) ?? []
        self.tools = try c.decodeIfPresent([PluginTool].self, forKey: .tools) ?? []
        if self.id.utf16.count > 20 { throw schemaViolation("id must have at most 20 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.name.utf16.count > 200 { throw schemaViolation("name must have at most 200 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.description.utf16.count < 1 { throw schemaViolation("description must have at least 1 characters", at: c.codingPath + [CodingKeys.description]) }
        if self.description.utf16.count > 200 { throw schemaViolation("description must have at most 200 characters", at: c.codingPath + [CodingKeys.description]) }
        if let v = self.icon {
            if v.utf16.count < 1 { throw schemaViolation("icon must have at least 1 characters", at: c.codingPath + [CodingKeys.icon]) }
        }
        if self.server.count < 1 { throw schemaViolation("server must have at least 1 elements", at: c.codingPath + [CodingKeys.server]) }
        for e0 in self.server {
            if e0.utf16.count < 1 { throw schemaViolation("server elements must have at least 1 characters", at: c.codingPath + [CodingKeys.server]) }
        }
        if let v = self.skill {
            if v.utf16.count < 1 { throw schemaViolation("skill must have at least 1 characters", at: c.codingPath + [CodingKeys.skill]) }
        }
        if self.hosts.count > 100 { throw schemaViolation("hosts must have at most 100 elements", at: c.codingPath + [CodingKeys.hosts]) }
        for e0 in self.hosts {
            if e0.utf16.count < 1 { throw schemaViolation("hosts elements must have at least 1 characters", at: c.codingPath + [CodingKeys.hosts]) }
        }
        if self.config.count > 100 { throw schemaViolation("config must have at most 100 elements", at: c.codingPath + [CodingKeys.config]) }
        if self.events.count > 100 { throw schemaViolation("events must have at most 100 elements", at: c.codingPath + [CodingKeys.events]) }
        if self.tools.count > 100 { throw schemaViolation("tools must have at most 100 elements", at: c.codingPath + [CodingKeys.tools]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.schema, forKey: .schema)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.description, forKey: .description)
        try c.encodeIfPresent(self.iconGround, forKey: .iconGround)
        try c.encodeIfPresent(self.icon, forKey: .icon)
        try c.encode(self.version, forKey: .version)
        try c.encodeIfPresent(self.cove, forKey: .cove)
        try c.encode(self.server, forKey: .server)
        try c.encodeIfPresent(self.runsOn, forKey: .runsOn)
        try c.encodeIfPresent(self.skill, forKey: .skill)
        try c.encode(self.hosts, forKey: .hosts)
        try c.encode(self.login, forKey: .login)
        try c.encode(self.config, forKey: .config)
        try c.encode(self.events, forKey: .events)
        try c.encode(self.tools, forKey: .tools)
    }

    public enum RunsOn: String, Codable, Hashable, Sendable, CaseIterable {
        case hub
    }
}

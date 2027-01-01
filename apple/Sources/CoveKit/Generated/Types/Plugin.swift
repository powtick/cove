// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct Plugin: Codable, Hashable, Sendable {
    public var id: String
    /// The manifest's `id`: the same for every account of one service.
    public var kind: String
    /// The short name, unique in the domain. Its tools are `<key>__<tool>`.
    public var key: String
    public var name: String
    public var description: String
    /// Fetched with `plugin/icon`; the same id is the same picture.
    public var icon: String?
    public var installedVersion: String
    /// A newer version its library has.
    public var update: String?
    /// The library it came from; absent when it came from a folder.
    public var library: String?
    public var account: PluginAccount?
    public var accounts: [Plugin.Account]?
    public var adding: PluginLogin?
    /// Whether it works, or what stops it. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public var state: Plugin.State
    /// What is wrong, in the plugin's words. The plugin may still be running.
    public var problem: String?
    public var login: PluginLogin?
    /// When it last received an event; only while its sign-in has expired, to say for how long
    /// nothing came.
    public var lastEventAt: Timestamp?
    /// What its tools are called: a session's step shows `<name> · <title>` for the MCP tool
    /// `<key>__<tool>`.
    public var tools: [Plugin.Tool]
    public var hasLogin: Bool
    public var hasSettings: Bool
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var createdAt: Timestamp
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(
        id: String,
        kind: String,
        key: String,
        name: String,
        description: String,
        icon: String? = nil,
        installedVersion: String,
        update: String? = nil,
        library: String? = nil,
        account: PluginAccount? = nil,
        accounts: [Plugin.Account]? = nil,
        adding: PluginLogin? = nil,
        state: Plugin.State,
        problem: String? = nil,
        login: PluginLogin? = nil,
        lastEventAt: Timestamp? = nil,
        tools: [Plugin.Tool],
        hasLogin: Bool,
        hasSettings: Bool,
        createdAt: Timestamp,
        version: Int
    ) {
        self.id = id
        self.kind = kind
        self.key = key
        self.name = name
        self.description = description
        self.icon = icon
        self.installedVersion = installedVersion
        self.update = update
        self.library = library
        self.account = account
        self.accounts = accounts
        self.adding = adding
        self.state = state
        self.problem = problem
        self.login = login
        self.lastEventAt = lastEventAt
        self.tools = tools
        self.hasLogin = hasLogin
        self.hasSettings = hasSettings
        self.createdAt = createdAt
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case kind
        case key
        case name
        case description
        case icon
        case installedVersion = "installed_version"
        case update
        case library
        case account
        case accounts
        case adding
        case state
        case problem
        case login
        case lastEventAt = "last_event_at"
        case tools
        case hasLogin = "has_login"
        case hasSettings = "has_settings"
        case createdAt = "created_at"
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.kind = try c.decode(String.self, forKey: .kind)
        self.key = try c.decode(String.self, forKey: .key)
        self.name = try c.decode(String.self, forKey: .name)
        self.description = try c.decode(String.self, forKey: .description)
        self.icon = try c.decodeIfPresent(String.self, forKey: .icon)
        self.installedVersion = try c.decode(String.self, forKey: .installedVersion)
        self.update = try c.decodeIfPresent(String.self, forKey: .update)
        self.library = try c.decodeIfPresent(String.self, forKey: .library)
        self.account = try c.decodeIfPresent(PluginAccount.self, forKey: .account)
        self.accounts = try c.decodeIfPresent([Plugin.Account].self, forKey: .accounts)
        self.adding = try c.decodeIfPresent(PluginLogin.self, forKey: .adding)
        self.state = try c.decode(Plugin.State.self, forKey: .state)
        self.problem = try c.decodeIfPresent(String.self, forKey: .problem)
        self.login = try c.decodeIfPresent(PluginLogin.self, forKey: .login)
        self.lastEventAt = try c.decodeIfPresent(Timestamp.self, forKey: .lastEventAt)
        self.tools = try c.decode([Plugin.Tool].self, forKey: .tools)
        self.hasLogin = try c.decode(Bool.self, forKey: .hasLogin)
        self.hasSettings = try c.decode(Bool.self, forKey: .hasSettings)
        self.createdAt = try c.decode(Timestamp.self, forKey: .createdAt)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.kind.utf16.count > 20 { throw schemaViolation("kind must have at most 20 characters", at: c.codingPath + [CodingKeys.kind]) }
        if self.key.utf16.count > 20 { throw schemaViolation("key must have at most 20 characters", at: c.codingPath + [CodingKeys.key]) }
        if let v = self.library {
            if v.utf16.count < 1 { throw schemaViolation("library must have at least 1 characters", at: c.codingPath + [CodingKeys.library]) }
        }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.key, forKey: .key)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.description, forKey: .description)
        try c.encodeIfPresent(self.icon, forKey: .icon)
        try c.encode(self.installedVersion, forKey: .installedVersion)
        try c.encodeIfPresent(self.update, forKey: .update)
        try c.encodeIfPresent(self.library, forKey: .library)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encodeIfPresent(self.accounts, forKey: .accounts)
        try c.encodeIfPresent(self.adding, forKey: .adding)
        try c.encode(self.state, forKey: .state)
        try c.encodeIfPresent(self.problem, forKey: .problem)
        try c.encodeIfPresent(self.login, forKey: .login)
        try c.encodeIfPresent(self.lastEventAt, forKey: .lastEventAt)
        try c.encode(self.tools, forKey: .tools)
        try c.encode(self.hasLogin, forKey: .hasLogin)
        try c.encode(self.hasSettings, forKey: .hasSettings)
        try c.encode(self.createdAt, forKey: .createdAt)
        try c.encode(self.version, forKey: .version)
    }

    public struct Account: Codable, Hashable, Sendable {
        public var id: String
        public var name: String
        public var slot: String
        /// This account's state. Open enum: unknown values must be accepted and kept. Values
        /// starting with `_` are reserved for extensions.
        public var state: Plugin.Account.State
        /// The object's version as last read; a different one gets `conflict`.
        public var version: Int
        public var problem: String?
        public var login: PluginLogin?

        public init(
            id: String,
            name: String,
            slot: String,
            state: Plugin.Account.State,
            version: Int,
            problem: String? = nil,
            login: PluginLogin? = nil
        ) {
            self.id = id
            self.name = name
            self.slot = slot
            self.state = state
            self.version = version
            self.problem = problem
            self.login = login
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case name
            case slot
            case state
            case version
            case problem
            case login
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.name = try c.decode(String.self, forKey: .name)
            self.slot = try c.decode(String.self, forKey: .slot)
            self.state = try c.decode(Plugin.Account.State.self, forKey: .state)
            self.version = try c.decode(Int.self, forKey: .version)
            self.problem = try c.decodeIfPresent(String.self, forKey: .problem)
            self.login = try c.decodeIfPresent(PluginLogin.self, forKey: .login)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
            if self.slot.utf16.count < 1 { throw schemaViolation("slot must have at least 1 characters", at: c.codingPath + [CodingKeys.slot]) }
            if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
            if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.slot, forKey: .slot)
            try c.encode(self.state, forKey: .state)
            try c.encode(self.version, forKey: .version)
            try c.encodeIfPresent(self.problem, forKey: .problem)
            try c.encodeIfPresent(self.login, forKey: .login)
        }

        /// This account's state. Open enum: unknown values must be accepted and kept. Values
        /// starting with `_` are reserved for extensions.
        public struct State: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `needs_login`
            public static let needsLogin = State(rawValue: "needs_login")
            /// `needs_settings`
            public static let needsSettings = State(rawValue: "needs_settings")
            /// `starting`
            public static let starting = State(rawValue: "starting")
            /// `running`
            public static let running = State(rawValue: "running")
            /// `login_expired`
            public static let loginExpired = State(rawValue: "login_expired")
            /// `failed`
            public static let failed = State(rawValue: "failed")
            /// `disabled`
            public static let disabled = State(rawValue: "disabled")

            /// The values this version knows.
            public static let knownValues: [State] = [.needsLogin, .needsSettings, .starting, .running, .loginExpired, .failed, .disabled]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }

    /// Whether it works, or what stops it. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public struct State: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `needs_login`
        public static let needsLogin = State(rawValue: "needs_login")
        /// `needs_settings`
        public static let needsSettings = State(rawValue: "needs_settings")
        /// `starting`
        public static let starting = State(rawValue: "starting")
        /// `running`
        public static let running = State(rawValue: "running")
        /// `login_expired`
        public static let loginExpired = State(rawValue: "login_expired")
        /// `failed`
        public static let failed = State(rawValue: "failed")
        /// `disabled`
        public static let disabled = State(rawValue: "disabled")

        /// The values this version knows.
        public static let knownValues: [State] = [.needsLogin, .needsSettings, .starting, .running, .loginExpired, .failed, .disabled]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    public struct Tool: Codable, Hashable, Sendable {
        public var name: String
        public var title: String

        public init(name: String, title: String) {
            self.name = name
            self.title = title
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case title
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decode(String.self, forKey: .name)
            self.title = try c.decode(String.self, forKey: .title)
            if self.name.utf16.count > 30 { throw schemaViolation("name must have at most 30 characters", at: c.codingPath + [CodingKeys.name]) }
            if self.title.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
            if self.title.utf16.count > 200 { throw schemaViolation("title must have at most 200 characters", at: c.codingPath + [CodingKeys.title]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.title, forKey: .title)
        }
    }
}

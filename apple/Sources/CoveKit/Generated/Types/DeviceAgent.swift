// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// An agent on a device, as the node last probed it.
public struct DeviceAgent: Codable, Hashable, Sendable {
    /// ABP agent id.
    public var agent: String
    public var name: String
    public var installed: Bool
    /// Cove knows how to install it on this device.
    public var installable: Bool
    public var version: String?
    /// The newest version its vendor offers, only when it is newer than the installed one. Absent
    /// when the node could not find out.
    public var latestVersion: String?
    public var models: [MenuModel]?
    public var login: DeviceAgent.Login
    /// An install, update or login in progress in a setup terminal.
    public var setup: DeviceAgent.Setup?
    /// The last install or update, when it failed. Kept until the next setup of this agent or until
    /// its version changes. Sign-ins are never reported.
    public var failedSetup: DeviceAgent.FailedSetup?
    /// The last setup of this agent that ended, of any kind and however it ended. Kept until the
    /// next one ends. Absent while the node is offline, when none has ended since it started, and
    /// from older nodes.
    public var finishedSetup: DeviceAgent.FinishedSetup?
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var checkedAt: Timestamp

    public init(
        agent: String,
        name: String,
        installed: Bool,
        installable: Bool,
        version: String? = nil,
        latestVersion: String? = nil,
        models: [MenuModel]? = nil,
        login: DeviceAgent.Login,
        setup: DeviceAgent.Setup? = nil,
        failedSetup: DeviceAgent.FailedSetup? = nil,
        finishedSetup: DeviceAgent.FinishedSetup? = nil,
        checkedAt: Timestamp
    ) {
        self.agent = agent
        self.name = name
        self.installed = installed
        self.installable = installable
        self.version = version
        self.latestVersion = latestVersion
        self.models = models
        self.login = login
        self.setup = setup
        self.failedSetup = failedSetup
        self.finishedSetup = finishedSetup
        self.checkedAt = checkedAt
    }

    private enum CodingKeys: String, CodingKey {
        case agent
        case name
        case installed
        case installable
        case version
        case latestVersion = "latest_version"
        case models
        case login
        case setup
        case failedSetup = "failed_setup"
        case finishedSetup = "finished_setup"
        case checkedAt = "checked_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.name = try c.decode(String.self, forKey: .name)
        self.installed = try c.decode(Bool.self, forKey: .installed)
        self.installable = try c.decode(Bool.self, forKey: .installable)
        self.version = try c.decodeIfPresent(String.self, forKey: .version)
        self.latestVersion = try c.decodeIfPresent(String.self, forKey: .latestVersion)
        self.models = try c.decodeIfPresent([MenuModel].self, forKey: .models)
        self.login = try c.decode(DeviceAgent.Login.self, forKey: .login)
        self.setup = try c.decodeIfPresent(DeviceAgent.Setup.self, forKey: .setup)
        self.failedSetup = try c.decodeIfPresent(DeviceAgent.FailedSetup.self, forKey: .failedSetup)
        self.finishedSetup = try c.decodeIfPresent(DeviceAgent.FinishedSetup.self, forKey: .finishedSetup)
        self.checkedAt = try c.decode(Timestamp.self, forKey: .checkedAt)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.agent, forKey: .agent)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.installed, forKey: .installed)
        try c.encode(self.installable, forKey: .installable)
        try c.encodeIfPresent(self.version, forKey: .version)
        try c.encodeIfPresent(self.latestVersion, forKey: .latestVersion)
        try c.encodeIfPresent(self.models, forKey: .models)
        try c.encode(self.login, forKey: .login)
        try c.encodeIfPresent(self.setup, forKey: .setup)
        try c.encodeIfPresent(self.failedSetup, forKey: .failedSetup)
        try c.encodeIfPresent(self.finishedSetup, forKey: .finishedSetup)
        try c.encode(self.checkedAt, forKey: .checkedAt)
    }

    public struct Login: Codable, Hashable, Sendable {
        /// Whether the agent is signed in on this device. Open enum: unknown values must be
        /// accepted and kept. Values starting with `_` are reserved for extensions. Unknown values
        /// are treated as `unknown`.
        public var state: DeviceAgent.Login.State
        /// How it is signed in (subscription, key, …), from the agent data table.
        public var method: String?
        public var account: String?
        /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
        public var expiresAt: Timestamp?

        public init(
            state: DeviceAgent.Login.State,
            method: String? = nil,
            account: String? = nil,
            expiresAt: Timestamp? = nil
        ) {
            self.state = state
            self.method = method
            self.account = account
            self.expiresAt = expiresAt
        }

        private enum CodingKeys: String, CodingKey {
            case state
            case method
            case account
            case expiresAt = "expires_at"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.state = try c.decode(DeviceAgent.Login.State.self, forKey: .state)
            self.method = try c.decodeIfPresent(String.self, forKey: .method)
            self.account = try c.decodeIfPresent(String.self, forKey: .account)
            self.expiresAt = try c.decodeIfPresent(Timestamp.self, forKey: .expiresAt)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.state, forKey: .state)
            try c.encodeIfPresent(self.method, forKey: .method)
            try c.encodeIfPresent(self.account, forKey: .account)
            try c.encodeIfPresent(self.expiresAt, forKey: .expiresAt)
        }

        /// Whether the agent is signed in on this device. Open enum: unknown values must be
        /// accepted and kept. Values starting with `_` are reserved for extensions. Unknown values
        /// are treated as `unknown`.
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

            /// `ok`
            public static let ok = State(rawValue: "ok")
            /// `required`
            public static let required = State(rawValue: "required")
            /// `expired`
            public static let expired = State(rawValue: "expired")
            /// `unknown`
            public static let unknown = State(rawValue: "unknown")

            /// The values this version knows.
            public static let knownValues: [State] = [.ok, .required, .expired, .unknown]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }

            /// The value as this version understands it: itself when known, `.unknown` otherwise.
            public var normalized: State { isKnown ? self : .unknown }
        }
    }

    /// An install, update or login in progress in a setup terminal.
    public struct Setup: Codable, Hashable, Sendable {
        /// What the setup terminal does. Open enum: unknown values must be accepted and kept.
        /// Values starting with `_` are reserved for extensions.
        public var kind: DeviceAgent.Setup.Kind
        /// The setup terminal session.
        public var session: String
        /// The sign-in page hands back a code to type into this terminal.
        public var pastesCode: Bool?

        public init(kind: DeviceAgent.Setup.Kind, session: String, pastesCode: Bool? = nil) {
            self.kind = kind
            self.session = session
            self.pastesCode = pastesCode
        }

        private enum CodingKeys: String, CodingKey {
            case kind
            case session
            case pastesCode = "pastes_code"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.kind = try c.decode(DeviceAgent.Setup.Kind.self, forKey: .kind)
            self.session = try c.decode(String.self, forKey: .session)
            self.pastesCode = try c.decodeIfPresent(Bool.self, forKey: .pastesCode)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.kind, forKey: .kind)
            try c.encode(self.session, forKey: .session)
            try c.encodeIfPresent(self.pastesCode, forKey: .pastesCode)
        }

        /// What the setup terminal does. Open enum: unknown values must be accepted and kept.
        /// Values starting with `_` are reserved for extensions.
        public struct Kind: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `install`
            public static let install = Kind(rawValue: "install")
            /// `update`
            public static let update = Kind(rawValue: "update")
            /// `login`
            public static let login = Kind(rawValue: "login")

            /// The values this version knows.
            public static let knownValues: [Kind] = [.install, .update, .login]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }

    /// The last install or update, when it failed. Kept until the next setup of this agent or until
    /// its version changes. Sign-ins are never reported.
    public struct FailedSetup: Codable, Hashable, Sendable {
        /// What failed. Open enum: unknown values must be accepted and kept. Values starting with
        /// `_` are reserved for extensions.
        public var kind: DeviceAgent.FailedSetup.Kind
        /// The setup terminal session it ran in.
        public var session: String
        /// The end of its output as plain text; may be empty.
        public var output: String

        public init(kind: DeviceAgent.FailedSetup.Kind, session: String, output: String) {
            self.kind = kind
            self.session = session
            self.output = output
        }

        private enum CodingKeys: String, CodingKey {
            case kind
            case session
            case output
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.kind = try c.decode(DeviceAgent.FailedSetup.Kind.self, forKey: .kind)
            self.session = try c.decode(String.self, forKey: .session)
            self.output = try c.decode(String.self, forKey: .output)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.kind, forKey: .kind)
            try c.encode(self.session, forKey: .session)
            try c.encode(self.output, forKey: .output)
        }

        /// What failed. Open enum: unknown values must be accepted and kept. Values starting with
        /// `_` are reserved for extensions.
        public struct Kind: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `install`
            public static let install = Kind(rawValue: "install")
            /// `update`
            public static let update = Kind(rawValue: "update")

            /// The values this version knows.
            public static let knownValues: [Kind] = [.install, .update]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }

    /// The last setup of this agent that ended, of any kind and however it ended. Kept until the
    /// next one ends. Absent while the node is offline, when none has ended since it started, and
    /// from older nodes.
    public struct FinishedSetup: Codable, Hashable, Sendable {
        /// The setup terminal session.
        public var session: String

        public init(session: String) {
            self.session = session
        }

        private enum CodingKeys: String, CodingKey {
            case session
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.session = try c.decode(String.self, forKey: .session)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.session, forKey: .session)
        }
    }
}

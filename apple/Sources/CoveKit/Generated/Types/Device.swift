// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A physical device with its roles. No session counts: sessions are in the session list.
public struct Device: Codable, Hashable, Sendable {
    public var id: String
    /// Unique in the domain, ignoring case.
    public var name: String
    /// Operating system of a device. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public var platform: Device.Platform
    public var arch: String?
    public var osVersion: String?
    public var model: String?
    public var isHub: Bool
    public var hub: Device.Hub?
    public var node: Device.Node?
    public var clients: [Client]
    /// Latest sample; absent for client-only devices and offline nodes.
    public var resources: Resources?
    public var online: Bool
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var lastSeenAt: Timestamp?
    /// The caller's own client runs on it.
    public var local: Bool
    public var version: Int

    public init(
        id: String,
        name: String,
        platform: Device.Platform,
        arch: String? = nil,
        osVersion: String? = nil,
        model: String? = nil,
        isHub: Bool,
        hub: Device.Hub? = nil,
        node: Device.Node? = nil,
        clients: [Client],
        resources: Resources? = nil,
        online: Bool,
        lastSeenAt: Timestamp? = nil,
        local: Bool,
        version: Int
    ) {
        self.id = id
        self.name = name
        self.platform = platform
        self.arch = arch
        self.osVersion = osVersion
        self.model = model
        self.isHub = isHub
        self.hub = hub
        self.node = node
        self.clients = clients
        self.resources = resources
        self.online = online
        self.lastSeenAt = lastSeenAt
        self.local = local
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case platform
        case arch
        case osVersion = "os_version"
        case model
        case isHub = "is_hub"
        case hub
        case node
        case clients
        case resources
        case online
        case lastSeenAt = "last_seen_at"
        case local
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decode(String.self, forKey: .name)
        self.platform = try c.decode(Device.Platform.self, forKey: .platform)
        self.arch = try c.decodeIfPresent(String.self, forKey: .arch)
        self.osVersion = try c.decodeIfPresent(String.self, forKey: .osVersion)
        self.model = try c.decodeIfPresent(String.self, forKey: .model)
        self.isHub = try c.decode(Bool.self, forKey: .isHub)
        self.hub = try c.decodeIfPresent(Device.Hub.self, forKey: .hub)
        self.node = try c.decodeIfPresent(Device.Node.self, forKey: .node)
        self.clients = try c.decode([Client].self, forKey: .clients)
        self.resources = try c.decodeIfPresent(Resources.self, forKey: .resources)
        self.online = try c.decode(Bool.self, forKey: .online)
        self.lastSeenAt = try c.decodeIfPresent(Timestamp.self, forKey: .lastSeenAt)
        self.local = try c.decode(Bool.self, forKey: .local)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.platform, forKey: .platform)
        try c.encodeIfPresent(self.arch, forKey: .arch)
        try c.encodeIfPresent(self.osVersion, forKey: .osVersion)
        try c.encodeIfPresent(self.model, forKey: .model)
        try c.encode(self.isHub, forKey: .isHub)
        try c.encodeIfPresent(self.hub, forKey: .hub)
        try c.encodeIfPresent(self.node, forKey: .node)
        try c.encode(self.clients, forKey: .clients)
        try c.encodeIfPresent(self.resources, forKey: .resources)
        try c.encode(self.online, forKey: .online)
        try c.encodeIfPresent(self.lastSeenAt, forKey: .lastSeenAt)
        try c.encode(self.local, forKey: .local)
        try c.encode(self.version, forKey: .version)
    }

    /// Operating system of a device. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public struct Platform: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `macos`
        public static let macos = Platform(rawValue: "macos")
        /// `linux`
        public static let linux = Platform(rawValue: "linux")
        /// `windows`
        public static let windows = Platform(rawValue: "windows")
        /// `ios`
        public static let ios = Platform(rawValue: "ios")
        /// `ipados`
        public static let ipados = Platform(rawValue: "ipados")

        /// The values this version knows.
        public static let knownValues: [Platform] = [.macos, .linux, .windows, .ios, .ipados]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }

    public struct Hub: Codable, Hashable, Sendable {
        public var version: String
        /// How the hub or node is installed. Open enum: unknown values must be accepted and kept.
        /// Values starting with `_` are reserved for extensions.
        public var install: Device.Hub.Install

        public init(version: String, install: Device.Hub.Install) {
            self.version = version
            self.install = install
        }

        private enum CodingKeys: String, CodingKey {
            case version
            case install
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.version = try c.decode(String.self, forKey: .version)
            self.install = try c.decode(Device.Hub.Install.self, forKey: .install)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.version, forKey: .version)
            try c.encode(self.install, forKey: .install)
        }

        /// How the hub or node is installed. Open enum: unknown values must be accepted and kept.
        /// Values starting with `_` are reserved for extensions.
        public struct Install: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `docker`
            public static let docker = Install(rawValue: "docker")
            /// `direct`
            public static let direct = Install(rawValue: "direct")

            /// The values this version knows.
            public static let knownValues: [Install] = [.docker, .direct]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }

    public struct Node: Codable, Hashable, Sendable {
        /// The ABP host id for this node in hosts/list.
        public var hostID: String?
        public var version: String
        public var online: Bool
        /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
        public var lastSeenAt: Timestamp?
        /// This node's state in the domain's latest update round, including while offline. Pending
        /// targets are omitted.
        public var update: UpdateTargetState?
        /// With update failed, why: download_failed, release_unavailable (the hub has no file for
        /// this platform), signature_invalid, rollback_start_failed (the new version did not
        /// start), update_unsupported, or another name a client does not know.
        public var updateError: String?
        /// Why the node cannot write its outbox. Open enum: unknown values must be accepted and
        /// kept. Values starting with `_` are reserved for extensions.
        public var outboxError: Device.Node.OutboxError?
        public var agents: [DeviceAgent]
        public var agentFiles: [AgentFileStatus]?
        /// Most recent terminal host check on a connected macOS node.
        public var loginKeychain: Device.Node.LoginKeychain?

        public init(
            hostID: String? = nil,
            version: String,
            online: Bool,
            lastSeenAt: Timestamp? = nil,
            update: UpdateTargetState? = nil,
            updateError: String? = nil,
            outboxError: Device.Node.OutboxError? = nil,
            agents: [DeviceAgent],
            agentFiles: [AgentFileStatus]? = nil,
            loginKeychain: Device.Node.LoginKeychain? = nil
        ) {
            self.hostID = hostID
            self.version = version
            self.online = online
            self.lastSeenAt = lastSeenAt
            self.update = update
            self.updateError = updateError
            self.outboxError = outboxError
            self.agents = agents
            self.agentFiles = agentFiles
            self.loginKeychain = loginKeychain
        }

        private enum CodingKeys: String, CodingKey {
            case hostID = "host_id"
            case version
            case online
            case lastSeenAt = "last_seen_at"
            case update
            case updateError = "update_error"
            case outboxError = "outbox_error"
            case agents
            case agentFiles = "agent_files"
            case loginKeychain = "login_keychain"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.hostID = try c.decodeIfPresent(String.self, forKey: .hostID)
            self.version = try c.decode(String.self, forKey: .version)
            self.online = try c.decode(Bool.self, forKey: .online)
            self.lastSeenAt = try c.decodeIfPresent(Timestamp.self, forKey: .lastSeenAt)
            self.update = try c.decodeIfPresent(UpdateTargetState.self, forKey: .update)
            self.updateError = try c.decodeIfPresent(String.self, forKey: .updateError)
            self.outboxError = try c.decodeIfPresent(Device.Node.OutboxError.self, forKey: .outboxError)
            self.agents = try c.decode([DeviceAgent].self, forKey: .agents)
            self.agentFiles = try c.decodeIfPresent([AgentFileStatus].self, forKey: .agentFiles)
            self.loginKeychain = try c.decodeIfPresent(Device.Node.LoginKeychain.self, forKey: .loginKeychain)
            if let v = self.hostID {
                if v.utf16.count < 1 { throw schemaViolation("host_id must have at least 1 characters", at: c.codingPath + [CodingKeys.hostID]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.hostID, forKey: .hostID)
            try c.encode(self.version, forKey: .version)
            try c.encode(self.online, forKey: .online)
            try c.encodeIfPresent(self.lastSeenAt, forKey: .lastSeenAt)
            try c.encodeIfPresent(self.update, forKey: .update)
            try c.encodeIfPresent(self.updateError, forKey: .updateError)
            try c.encodeIfPresent(self.outboxError, forKey: .outboxError)
            try c.encode(self.agents, forKey: .agents)
            try c.encodeIfPresent(self.agentFiles, forKey: .agentFiles)
            try c.encodeIfPresent(self.loginKeychain, forKey: .loginKeychain)
        }

        /// Why the node cannot write its outbox. Open enum: unknown values must be accepted and
        /// kept. Values starting with `_` are reserved for extensions.
        public struct OutboxError: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `outbox_disk_full`
            public static let outboxDiskFull = OutboxError(rawValue: "outbox_disk_full")
            /// `outbox_permission`
            public static let outboxPermission = OutboxError(rawValue: "outbox_permission")

            /// The values this version knows.
            public static let knownValues: [OutboxError] = [.outboxDiskFull, .outboxPermission]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }

        /// Most recent terminal host check on a connected macOS node.
        public struct LoginKeychain: Codable, Hashable, Sendable {
            /// Login keychain access from a terminal on this node. Open enum: unknown values must
            /// be accepted and kept. Values starting with `_` are reserved for extensions.
            public var state: Device.Node.LoginKeychain.State
            /// Recovery guidance when access could not be confirmed.
            public var action: String?

            public init(state: Device.Node.LoginKeychain.State, action: String? = nil) {
                self.state = state
                self.action = action
            }

            private enum CodingKeys: String, CodingKey {
                case state
                case action
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.state = try c.decode(Device.Node.LoginKeychain.State.self, forKey: .state)
                self.action = try c.decodeIfPresent(String.self, forKey: .action)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.state, forKey: .state)
                try c.encodeIfPresent(self.action, forKey: .action)
            }

            /// Login keychain access from a terminal on this node. Open enum: unknown values must
            /// be accepted and kept. Values starting with `_` are reserved for extensions.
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

                /// `readable`
                public static let readable = State(rawValue: "readable")
                /// `unreadable`
                public static let unreadable = State(rawValue: "unreadable")
                /// `no_desktop`
                public static let noDesktop = State(rawValue: "no_desktop")
                /// `mismatch`
                public static let mismatch = State(rawValue: "mismatch")
                /// `busy`
                public static let busy = State(rawValue: "busy")
                /// `unverified`
                public static let unverified = State(rawValue: "unverified")

                /// The values this version knows.
                public static let knownValues: [State] = [.readable, .unreadable, .noDesktop, .mismatch, .busy, .unverified]

                /// Whether this version knows the value.
                public var isKnown: Bool { Self.knownValues.contains(self) }
            }
        }
    }
}

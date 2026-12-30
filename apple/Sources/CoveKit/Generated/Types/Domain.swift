// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// The domain as the hub's drawer shows it.
public struct Domain: Codable, Hashable, Sendable {
    public var hubID: String
    public var name: String
    /// The logo's content (`GET /files/{ref}`): a square picture clients draw as a circle.
    public var logo: String?
    public var hubVersion: String
    /// How the hub or node is installed. Open enum: unknown values must be accepted and kept.
    /// Values starting with `_` are reserved for extensions.
    public var install: Domain.Install
    /// Hub addresses (`host:port`). With lan_first, give the first address a head start. Otherwise
    /// try all addresses in parallel.
    public var addrs: [String]
    /// The first address is the LAN endpoint. The optional second address is a relay.
    public var lanFirst: Bool?
    /// SHA-256 of the hub certificate's public key (SPKI), standard base64; clients and nodes pin
    /// it.
    public var fingerprint: String
    public var settings: Domain.Settings
    public var update: Domain.Update
    public var backup: Domain.Backup
    /// How the recovery key was made. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public var recoveryMethod: Domain.RecoveryMethod

    public init(
        hubID: String,
        name: String,
        logo: String? = nil,
        hubVersion: String,
        install: Domain.Install,
        addrs: [String],
        lanFirst: Bool? = nil,
        fingerprint: String,
        settings: Domain.Settings,
        update: Domain.Update,
        backup: Domain.Backup,
        recoveryMethod: Domain.RecoveryMethod
    ) {
        self.hubID = hubID
        self.name = name
        self.logo = logo
        self.hubVersion = hubVersion
        self.install = install
        self.addrs = addrs
        self.lanFirst = lanFirst
        self.fingerprint = fingerprint
        self.settings = settings
        self.update = update
        self.backup = backup
        self.recoveryMethod = recoveryMethod
    }

    private enum CodingKeys: String, CodingKey {
        case hubID = "hub_id"
        case name
        case logo
        case hubVersion = "hub_version"
        case install
        case addrs
        case lanFirst = "lan_first"
        case fingerprint
        case settings
        case update
        case backup
        case recoveryMethod = "recovery_method"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.hubID = try c.decode(String.self, forKey: .hubID)
        self.name = try c.decode(String.self, forKey: .name)
        self.logo = try c.decodeIfPresent(String.self, forKey: .logo)
        self.hubVersion = try c.decode(String.self, forKey: .hubVersion)
        self.install = try c.decode(Domain.Install.self, forKey: .install)
        self.addrs = try c.decode([String].self, forKey: .addrs)
        self.lanFirst = try c.decodeIfPresent(Bool.self, forKey: .lanFirst)
        self.fingerprint = try c.decode(String.self, forKey: .fingerprint)
        self.settings = try c.decode(Domain.Settings.self, forKey: .settings)
        self.update = try c.decode(Domain.Update.self, forKey: .update)
        self.backup = try c.decode(Domain.Backup.self, forKey: .backup)
        self.recoveryMethod = try c.decode(Domain.RecoveryMethod.self, forKey: .recoveryMethod)
        if self.hubID.utf16.count < 1 { throw schemaViolation("hub_id must have at least 1 characters", at: c.codingPath + [CodingKeys.hubID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.hubID, forKey: .hubID)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.logo, forKey: .logo)
        try c.encode(self.hubVersion, forKey: .hubVersion)
        try c.encode(self.install, forKey: .install)
        try c.encode(self.addrs, forKey: .addrs)
        try c.encodeIfPresent(self.lanFirst, forKey: .lanFirst)
        try c.encode(self.fingerprint, forKey: .fingerprint)
        try c.encode(self.settings, forKey: .settings)
        try c.encode(self.update, forKey: .update)
        try c.encode(self.backup, forKey: .backup)
        try c.encode(self.recoveryMethod, forKey: .recoveryMethod)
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

    public struct Settings: Codable, Hashable, Sendable {
        public var backup: Domain.Settings.Backup
        public var connection: Domain.Settings.Connection
        /// Absent on a hub from before scheduled tasks.
        public var automations: Domain.Settings.Automations?

        public init(
            backup: Domain.Settings.Backup,
            connection: Domain.Settings.Connection,
            automations: Domain.Settings.Automations? = nil
        ) {
            self.backup = backup
            self.connection = connection
            self.automations = automations
        }

        private enum CodingKeys: String, CodingKey {
            case backup
            case connection
            case automations
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.backup = try c.decode(Domain.Settings.Backup.self, forKey: .backup)
            self.connection = try c.decode(Domain.Settings.Connection.self, forKey: .connection)
            self.automations = try c.decodeIfPresent(Domain.Settings.Automations.self, forKey: .automations)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.backup, forKey: .backup)
            try c.encode(self.connection, forKey: .connection)
            try c.encodeIfPresent(self.automations, forKey: .automations)
        }

        public struct Backup: Codable, Hashable, Sendable {
            public var value: BackupSettings
            public var version: Int

            public init(value: BackupSettings, version: Int) {
                self.value = value
                self.version = version
            }

            private enum CodingKeys: String, CodingKey {
                case value
                case version
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.value = try c.decode(BackupSettings.self, forKey: .value)
                self.version = try c.decode(Int.self, forKey: .version)
                if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
                if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.value, forKey: .value)
                try c.encode(self.version, forKey: .version)
            }
        }

        public struct Connection: Codable, Hashable, Sendable {
            public var value: ConnectionSettings
            public var version: Int

            public init(value: ConnectionSettings, version: Int) {
                self.value = value
                self.version = version
            }

            private enum CodingKeys: String, CodingKey {
                case value
                case version
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.value = try c.decode(ConnectionSettings.self, forKey: .value)
                self.version = try c.decode(Int.self, forKey: .version)
                if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
                if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.value, forKey: .value)
                try c.encode(self.version, forKey: .version)
            }
        }

        /// Absent on a hub from before scheduled tasks.
        public struct Automations: Codable, Hashable, Sendable {
            public var value: AutomationsSettings
            public var version: Int

            public init(value: AutomationsSettings, version: Int) {
                self.value = value
                self.version = version
            }

            private enum CodingKeys: String, CodingKey {
                case value
                case version
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.value = try c.decode(AutomationsSettings.self, forKey: .value)
                self.version = try c.decode(Int.self, forKey: .version)
                if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
                if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.value, forKey: .value)
                try c.encode(self.version, forKey: .version)
            }
        }
    }

    public struct Update: Codable, Hashable, Sendable {
        public var available: Domain.Update.Available?
        public var round: UpdateRound?
        /// True while a release check runs.
        public var checking: Bool?
        public var checkError: ReleaseError?

        public init(
            available: Domain.Update.Available? = nil,
            round: UpdateRound? = nil,
            checking: Bool? = nil,
            checkError: ReleaseError? = nil
        ) {
            self.available = available
            self.round = round
            self.checking = checking
            self.checkError = checkError
        }

        private enum CodingKeys: String, CodingKey {
            case available
            case round
            case checking
            case checkError = "check_error"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.available = try c.decodeIfPresent(Domain.Update.Available.self, forKey: .available)
            self.round = try c.decodeIfPresent(UpdateRound.self, forKey: .round)
            self.checking = try c.decodeIfPresent(Bool.self, forKey: .checking)
            self.checkError = try c.decodeIfPresent(ReleaseError.self, forKey: .checkError)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.available, forKey: .available)
            try c.encodeIfPresent(self.round, forKey: .round)
            try c.encodeIfPresent(self.checking, forKey: .checking)
            try c.encodeIfPresent(self.checkError, forKey: .checkError)
        }

        public struct Available: Codable, Hashable, Sendable {
            public var version: String
            public var notesURL: String?

            public init(version: String, notesURL: String? = nil) {
                self.version = version
                self.notesURL = notesURL
            }

            private enum CodingKeys: String, CodingKey {
                case version
                case notesURL = "notes_url"
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.version = try c.decode(String.self, forKey: .version)
                self.notesURL = try c.decodeIfPresent(String.self, forKey: .notesURL)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.version, forKey: .version)
                try c.encodeIfPresent(self.notesURL, forKey: .notesURL)
            }
        }
    }

    public struct Backup: Codable, Hashable, Sendable {
        public var running: Bool
        public var last: Domain.Backup.Last?

        public init(running: Bool, last: Domain.Backup.Last? = nil) {
            self.running = running
            self.last = last
        }

        private enum CodingKeys: String, CodingKey {
            case running
            case last
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.running = try c.decode(Bool.self, forKey: .running)
            self.last = try c.decodeIfPresent(Domain.Backup.Last.self, forKey: .last)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.running, forKey: .running)
            try c.encodeIfPresent(self.last, forKey: .last)
        }

        public struct Last: Codable, Hashable, Sendable {
            /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
            public var at: Timestamp
            public var ok: Bool
            public var sizeBytes: Int?
            public var error: String?

            public init(at: Timestamp, ok: Bool, sizeBytes: Int? = nil, error: String? = nil) {
                self.at = at
                self.ok = ok
                self.sizeBytes = sizeBytes
                self.error = error
            }

            private enum CodingKeys: String, CodingKey {
                case at
                case ok
                case sizeBytes = "size_bytes"
                case error
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.at = try c.decode(Timestamp.self, forKey: .at)
                self.ok = try c.decode(Bool.self, forKey: .ok)
                self.sizeBytes = try c.decodeIfPresent(Int.self, forKey: .sizeBytes)
                self.error = try c.decodeIfPresent(String.self, forKey: .error)
                if let v = self.sizeBytes {
                    if v < 0 { throw schemaViolation("size_bytes must be at least 0", at: c.codingPath + [CodingKeys.sizeBytes]) }
                    if v > 9007199254740991 { throw schemaViolation("size_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.sizeBytes]) }
                }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.at, forKey: .at)
                try c.encode(self.ok, forKey: .ok)
                try c.encodeIfPresent(self.sizeBytes, forKey: .sizeBytes)
                try c.encodeIfPresent(self.error, forKey: .error)
            }
        }
    }

    /// How the recovery key was made. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public struct RecoveryMethod: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `random`
        public static let random = RecoveryMethod(rawValue: "random")
        /// `passphrase`
        public static let passphrase = RecoveryMethod(rawValue: "passphrase")

        /// The values this version knows.
        public static let knownValues: [RecoveryMethod] = [.random, .passphrase]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

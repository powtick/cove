// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum DomainUpdateSettingsParams: Codable, Hashable, Sendable {
    case backup(DomainUpdateSettingsParams.Backup)
    case connection(DomainUpdateSettingsParams.Connection)
    case automations(DomainUpdateSettingsParams.Automations)
    /// A `key` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `key` of this value.
    public var key: String {
        switch self {
        case .backup: return "backup"
        case .connection: return "connection"
        case .automations: return "automations"
        case .unknown(let value): return value["key"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("key"))
        if let known = try DomainUpdateSettingsParams(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "backup":
            self = .backup(try DomainUpdateSettingsParams.Backup(from: decoder))
        case "connection":
            self = .connection(try DomainUpdateSettingsParams.Connection(from: decoder))
        case "automations":
            self = .automations(try DomainUpdateSettingsParams.Automations(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .backup(let value):
            try value.encode(to: encoder)
        case .connection(let value):
            try value.encode(to: encoder)
        case .automations(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Backup: Codable, Hashable, Sendable {
        public var value: BackupSettings
        /// The object's version as last read; a different one gets `conflict`.
        public var version: Int

        public init(value: BackupSettings, version: Int) {
            self.value = value
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case value
            case version
            case _tag = "key"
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
            try c.encode("backup", forKey: ._tag)
            try c.encode(self.value, forKey: .value)
            try c.encode(self.version, forKey: .version)
        }
    }

    public struct Connection: Codable, Hashable, Sendable {
        public var value: ConnectionSettings
        /// The object's version as last read; a different one gets `conflict`.
        public var version: Int

        public init(value: ConnectionSettings, version: Int) {
            self.value = value
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case value
            case version
            case _tag = "key"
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
            try c.encode("connection", forKey: ._tag)
            try c.encode(self.value, forKey: .value)
            try c.encode(self.version, forKey: .version)
        }
    }

    public struct Automations: Codable, Hashable, Sendable {
        public var value: AutomationsSettings
        /// The object's version as last read; a different one gets `conflict`.
        public var version: Int

        public init(value: AutomationsSettings, version: Int) {
            self.value = value
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case value
            case version
            case _tag = "key"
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
            try c.encode("automations", forKey: ._tag)
            try c.encode(self.value, forKey: .value)
            try c.encode(self.version, forKey: .version)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct HelloResult: Codable, Hashable, Sendable {
    /// The version both use.
    public var api: Int
    public var hub: HelloResult.Hub
    public var client: HelloResult.ClientResult
    public var modules: [HubModule]
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var serverTime: Timestamp
    public var constants: SharedConstants

    public init(
        api: Int,
        hub: HelloResult.Hub,
        client: HelloResult.ClientResult,
        modules: [HubModule],
        serverTime: Timestamp,
        constants: SharedConstants
    ) {
        self.api = api
        self.hub = hub
        self.client = client
        self.modules = modules
        self.serverTime = serverTime
        self.constants = constants
    }

    private enum CodingKeys: String, CodingKey {
        case api
        case hub
        case client
        case modules
        case serverTime = "server_time"
        case constants
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.api = try c.decode(Int.self, forKey: .api)
        self.hub = try c.decode(HelloResult.Hub.self, forKey: .hub)
        self.client = try c.decode(HelloResult.ClientResult.self, forKey: .client)
        self.modules = try c.decode([HubModule].self, forKey: .modules)
        self.serverTime = try c.decode(Timestamp.self, forKey: .serverTime)
        self.constants = try c.decode(SharedConstants.self, forKey: .constants)
        if self.api < 1 { throw schemaViolation("api must be at least 1", at: c.codingPath + [CodingKeys.api]) }
        if self.api > 9007199254740991 { throw schemaViolation("api must be at most 9007199254740991", at: c.codingPath + [CodingKeys.api]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.api, forKey: .api)
        try c.encode(self.hub, forKey: .hub)
        try c.encode(self.client, forKey: .client)
        try c.encode(self.modules, forKey: .modules)
        try c.encode(self.serverTime, forKey: .serverTime)
        try c.encode(self.constants, forKey: .constants)
    }

    public struct Hub: Codable, Hashable, Sendable {
        public var id: String
        public var name: String
        public var version: String

        public init(id: String, name: String, version: String) {
            self.id = id
            self.name = name
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case name
            case version
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.name = try c.decode(String.self, forKey: .name)
            self.version = try c.decode(String.self, forKey: .version)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.version, forKey: .version)
        }
    }

    public struct ClientResult: Codable, Hashable, Sendable {
        public var id: String
        /// This client's device: “this device”.
        public var device: String

        public init(id: String, device: String) {
            self.id = id
            self.device = device
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case device
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.device = try c.decode(String.self, forKey: .device)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
            if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.device, forKey: .device)
        }
    }
}

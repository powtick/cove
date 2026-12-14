// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct HelloParams: Codable, Hashable, Sendable {
    /// `_cove` API versions the client speaks.
    public var api: [Int]
    public var client: HelloParams.ClientParams

    public init(api: [Int], client: HelloParams.ClientParams) {
        self.api = api
        self.client = client
    }

    private enum CodingKeys: String, CodingKey {
        case api
        case client
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.api = try c.decode([Int].self, forKey: .api)
        self.client = try c.decode(HelloParams.ClientParams.self, forKey: .client)
        if self.api.count < 1 { throw schemaViolation("api must have at least 1 elements", at: c.codingPath + [CodingKeys.api]) }
        for e0 in self.api {
            if e0 < 1 { throw schemaViolation("api elements must be at least 1", at: c.codingPath + [CodingKeys.api]) }
            if e0 > 9007199254740991 { throw schemaViolation("api elements must be at most 9007199254740991", at: c.codingPath + [CodingKeys.api]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.api, forKey: .api)
        try c.encode(self.client, forKey: .client)
    }

    public struct ClientParams: Codable, Hashable, Sendable {
        public var kind: ClientKind
        public var version: String

        public init(kind: ClientKind, version: String) {
            self.kind = kind
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case kind
            case version
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.kind = try c.decode(ClientKind.self, forKey: .kind)
            self.version = try c.decode(String.self, forKey: .version)
            if self.version.utf16.count < 1 { throw schemaViolation("version must have at least 1 characters", at: c.codingPath + [CodingKeys.version]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.kind, forKey: .kind)
            try c.encode(self.version, forKey: .version)
        }
    }
}

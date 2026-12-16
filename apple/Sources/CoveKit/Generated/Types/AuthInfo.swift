// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct AuthInfo: Codable, Hashable, Sendable {
    public var hubID: String
    public var domainName: String
    public var hubVersion: String
    public var api: AuthInfo.Api
    public var minClient: AuthInfo.MinClient
    public var latestClient: LatestClient?
    public var setupDone: Bool

    public init(
        hubID: String,
        domainName: String,
        hubVersion: String,
        api: AuthInfo.Api,
        minClient: AuthInfo.MinClient,
        latestClient: LatestClient? = nil,
        setupDone: Bool
    ) {
        self.hubID = hubID
        self.domainName = domainName
        self.hubVersion = hubVersion
        self.api = api
        self.minClient = minClient
        self.latestClient = latestClient
        self.setupDone = setupDone
    }

    private enum CodingKeys: String, CodingKey {
        case hubID = "hub_id"
        case domainName = "domain_name"
        case hubVersion = "hub_version"
        case api
        case minClient = "min_client"
        case latestClient = "latest_client"
        case setupDone = "setup_done"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.hubID = try c.decode(String.self, forKey: .hubID)
        self.domainName = try c.decode(String.self, forKey: .domainName)
        self.hubVersion = try c.decode(String.self, forKey: .hubVersion)
        self.api = try c.decode(AuthInfo.Api.self, forKey: .api)
        self.minClient = try c.decode(AuthInfo.MinClient.self, forKey: .minClient)
        self.latestClient = try c.decodeIfPresent(LatestClient.self, forKey: .latestClient)
        self.setupDone = try c.decode(Bool.self, forKey: .setupDone)
        if self.hubID.utf16.count < 1 { throw schemaViolation("hub_id must have at least 1 characters", at: c.codingPath + [CodingKeys.hubID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.hubID, forKey: .hubID)
        try c.encode(self.domainName, forKey: .domainName)
        try c.encode(self.hubVersion, forKey: .hubVersion)
        try c.encode(self.api, forKey: .api)
        try c.encode(self.minClient, forKey: .minClient)
        try c.encodeIfPresent(self.latestClient, forKey: .latestClient)
        try c.encode(self.setupDone, forKey: .setupDone)
    }

    public struct Api: Codable, Hashable, Sendable {
        public var min: Int
        public var max: Int

        public init(min: Int, max: Int) {
            self.min = min
            self.max = max
        }

        private enum CodingKeys: String, CodingKey {
            case min
            case max
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.min = try c.decode(Int.self, forKey: .min)
            self.max = try c.decode(Int.self, forKey: .max)
            if self.min < 1 { throw schemaViolation("min must be at least 1", at: c.codingPath + [CodingKeys.min]) }
            if self.min > 9007199254740991 { throw schemaViolation("min must be at most 9007199254740991", at: c.codingPath + [CodingKeys.min]) }
            if self.max < 1 { throw schemaViolation("max must be at least 1", at: c.codingPath + [CodingKeys.max]) }
            if self.max > 9007199254740991 { throw schemaViolation("max must be at most 9007199254740991", at: c.codingPath + [CodingKeys.max]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.min, forKey: .min)
            try c.encode(self.max, forKey: .max)
        }
    }

    public struct MinClient: Codable, Hashable, Sendable {
        public var desktop: String
        public var ios: String

        public init(desktop: String, ios: String) {
            self.desktop = desktop
            self.ios = ios
        }

        private enum CodingKeys: String, CodingKey {
            case desktop
            case ios
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.desktop = try c.decode(String.self, forKey: .desktop)
            self.ios = try c.decode(String.self, forKey: .ios)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.desktop, forKey: .desktop)
            try c.encode(self.ios, forKey: .ios)
        }
    }
}

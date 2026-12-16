// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct LatestClient: Codable, Hashable, Sendable {
    public var desktop: LatestClient.Desktop?
    public var ios: LatestClient.Ios?

    public init(desktop: LatestClient.Desktop? = nil, ios: LatestClient.Ios? = nil) {
        self.desktop = desktop
        self.ios = ios
    }

    private enum CodingKeys: String, CodingKey {
        case desktop
        case ios
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.desktop = try c.decodeIfPresent(LatestClient.Desktop.self, forKey: .desktop)
        self.ios = try c.decodeIfPresent(LatestClient.Ios.self, forKey: .ios)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.desktop, forKey: .desktop)
        try c.encodeIfPresent(self.ios, forKey: .ios)
    }

    public struct Desktop: Codable, Hashable, Sendable {
        public var version: String
        public var target: LatestClient.Desktop.Target
        public var size: Int
        public var sha256: String

        public init(version: String, target: LatestClient.Desktop.Target, size: Int, sha256: String) {
            self.version = version
            self.target = target
            self.size = size
            self.sha256 = sha256
        }

        private enum CodingKeys: String, CodingKey {
            case version
            case target
            case size
            case sha256
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.version = try c.decode(String.self, forKey: .version)
            self.target = try c.decode(LatestClient.Desktop.Target.self, forKey: .target)
            self.size = try c.decode(Int.self, forKey: .size)
            self.sha256 = try c.decode(String.self, forKey: .sha256)
            if self.size <= 0 { throw schemaViolation("size must be more than 0", at: c.codingPath + [CodingKeys.size]) }
            if self.size > 268435456 { throw schemaViolation("size must be at most 268435456", at: c.codingPath + [CodingKeys.size]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.version, forKey: .version)
            try c.encode(self.target, forKey: .target)
            try c.encode(self.size, forKey: .size)
            try c.encode(self.sha256, forKey: .sha256)
        }

        public enum Target: String, Codable, Hashable, Sendable, CaseIterable {
            case macosArm64 = "macos-arm64"
        }
    }

    public struct Ios: Codable, Hashable, Sendable {
        public var version: String

        public init(version: String) {
            self.version = version
        }

        private enum CodingKeys: String, CodingKey {
            case version
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.version = try c.decode(String.self, forKey: .version)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.version, forKey: .version)
        }
    }
}

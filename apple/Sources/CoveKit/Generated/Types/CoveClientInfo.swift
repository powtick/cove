// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// The client pairing (`ClientInfo` in the docs).
public struct CoveClientInfo: Codable, Hashable, Sendable {
    public var kind: ClientKind
    public var appVersion: String
    public var deviceName: String
    /// Operating system of a device. Open enum: unknown values must be accepted and kept. Values
    /// starting with `_` are reserved for extensions.
    public var platform: CoveClientInfo.Platform
    public var osVersion: String
    public var model: String?
    /// Sent by the desktop when it can read one; iOS does not.
    public var hardwareID: String?
    /// Sent when this client pairs again, so it keeps its client row and device.
    public var clientID: String?

    public init(
        kind: ClientKind,
        appVersion: String,
        deviceName: String,
        platform: CoveClientInfo.Platform,
        osVersion: String,
        model: String? = nil,
        hardwareID: String? = nil,
        clientID: String? = nil
    ) {
        self.kind = kind
        self.appVersion = appVersion
        self.deviceName = deviceName
        self.platform = platform
        self.osVersion = osVersion
        self.model = model
        self.hardwareID = hardwareID
        self.clientID = clientID
    }

    private enum CodingKeys: String, CodingKey {
        case kind
        case appVersion = "app_version"
        case deviceName = "device_name"
        case platform
        case osVersion = "os_version"
        case model
        case hardwareID = "hardware_id"
        case clientID = "client_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.kind = try c.decode(ClientKind.self, forKey: .kind)
        self.appVersion = try c.decode(String.self, forKey: .appVersion)
        self.deviceName = try c.decode(String.self, forKey: .deviceName)
        self.platform = try c.decode(CoveClientInfo.Platform.self, forKey: .platform)
        self.osVersion = try c.decode(String.self, forKey: .osVersion)
        self.model = try c.decodeIfPresent(String.self, forKey: .model)
        self.hardwareID = try c.decodeIfPresent(String.self, forKey: .hardwareID)
        self.clientID = try c.decodeIfPresent(String.self, forKey: .clientID)
        if let v = self.clientID {
            if v.utf16.count < 1 { throw schemaViolation("client_id must have at least 1 characters", at: c.codingPath + [CodingKeys.clientID]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.appVersion, forKey: .appVersion)
        try c.encode(self.deviceName, forKey: .deviceName)
        try c.encode(self.platform, forKey: .platform)
        try c.encode(self.osVersion, forKey: .osVersion)
        try c.encodeIfPresent(self.model, forKey: .model)
        try c.encodeIfPresent(self.hardwareID, forKey: .hardwareID)
        try c.encodeIfPresent(self.clientID, forKey: .clientID)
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
}

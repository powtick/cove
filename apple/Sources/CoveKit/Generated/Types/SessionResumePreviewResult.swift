// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionResumePreviewResult: Codable, Hashable, Sendable {
    /// What resuming needs: nothing, checking out the branch, or choosing where. Open enum: unknown
    /// values must be accepted and kept. Values starting with `_` are reserved for extensions.
    public var needs: SessionResumePreviewResult.Needs
    public var branch: String?
    public var deviceOnline: Bool
    public var serviceRemoved: Bool

    public init(
        needs: SessionResumePreviewResult.Needs,
        branch: String? = nil,
        deviceOnline: Bool,
        serviceRemoved: Bool
    ) {
        self.needs = needs
        self.branch = branch
        self.deviceOnline = deviceOnline
        self.serviceRemoved = serviceRemoved
    }

    private enum CodingKeys: String, CodingKey {
        case needs
        case branch
        case deviceOnline = "device_online"
        case serviceRemoved = "service_removed"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.needs = try c.decode(SessionResumePreviewResult.Needs.self, forKey: .needs)
        self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
        self.deviceOnline = try c.decode(Bool.self, forKey: .deviceOnline)
        self.serviceRemoved = try c.decode(Bool.self, forKey: .serviceRemoved)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.needs, forKey: .needs)
        try c.encodeIfPresent(self.branch, forKey: .branch)
        try c.encode(self.deviceOnline, forKey: .deviceOnline)
        try c.encode(self.serviceRemoved, forKey: .serviceRemoved)
    }

    /// What resuming needs: nothing, checking out the branch, or choosing where. Open enum: unknown
    /// values must be accepted and kept. Values starting with `_` are reserved for extensions.
    public struct Needs: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

        /// `ready`
        public static let ready = Needs(rawValue: "ready")
        /// `checkout`
        public static let checkout = Needs(rawValue: "checkout")
        /// `location`
        public static let location = Needs(rawValue: "location")

        /// The values this version knows.
        public static let knownValues: [Needs] = [.ready, .checkout, .location]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

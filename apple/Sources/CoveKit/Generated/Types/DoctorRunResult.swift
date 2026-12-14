// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DoctorRunResult: Codable, Hashable, Sendable {
    public var checks: [DoctorRunResult.Check]

    public init(checks: [DoctorRunResult.Check]) {
        self.checks = checks
    }

    private enum CodingKeys: String, CodingKey {
        case checks
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.checks = try c.decode([DoctorRunResult.Check].self, forKey: .checks)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.checks, forKey: .checks)
    }

    public struct Check: Codable, Hashable, Sendable {
        public var scope: String
        public var name: String
        public var ok: Bool
        public var reason: String?

        public init(scope: String, name: String, ok: Bool, reason: String? = nil) {
            self.scope = scope
            self.name = name
            self.ok = ok
            self.reason = reason
        }

        private enum CodingKeys: String, CodingKey {
            case scope
            case name
            case ok
            case reason
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.scope = try c.decode(String.self, forKey: .scope)
            self.name = try c.decode(String.self, forKey: .name)
            self.ok = try c.decode(Bool.self, forKey: .ok)
            self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.scope, forKey: .scope)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.ok, forKey: .ok)
            try c.encodeIfPresent(self.reason, forKey: .reason)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ReleaseError: Codable, Hashable, Sendable {
    public var name: ReleaseError.Name
    public var reason: ReleaseError.Reason

    public init(name: ReleaseError.Name, reason: ReleaseError.Reason) {
        self.name = name
        self.reason = reason
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case reason
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(ReleaseError.Name.self, forKey: .name)
        self.reason = try c.decode(ReleaseError.Reason.self, forKey: .reason)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.reason, forKey: .reason)
    }

    public enum Name: String, Codable, Hashable, Sendable, CaseIterable {
        case releaseCheckFailed = "release_check_failed"
    }

    public enum Reason: String, Codable, Hashable, Sendable, CaseIterable {
        case unauthorized
        case notFound = "not_found"
        case network
    }
}

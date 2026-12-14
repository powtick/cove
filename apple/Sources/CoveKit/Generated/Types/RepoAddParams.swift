// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RepoAddParams: Codable, Hashable, Sendable {
    public var device: String
    public var path: String

    public init(device: String, path: String) {
        self.device = device
        self.path = path
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case path
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.path = try c.decode(String.self, forKey: .path)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.path, forKey: .path)
    }
}

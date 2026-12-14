// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DeviceRenameParams: Codable, Hashable, Sendable {
    public var device: String
    public var name: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(device: String, name: String, version: Int) {
        self.device = device
        self.name = name
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case name
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.name = try c.decode(String.self, forKey: .name)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.version, forKey: .version)
    }
}

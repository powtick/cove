// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DeviceGetParams: Codable, Hashable, Sendable {
    public var device: String

    public init(device: String) {
        self.device = device
    }

    private enum CodingKeys: String, CodingKey {
        case device
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
    }
}

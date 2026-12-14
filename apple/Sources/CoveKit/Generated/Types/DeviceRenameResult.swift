// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DeviceRenameResult: Codable, Hashable, Sendable {
    public var device: Device

    public init(device: Device) {
        self.device = device
    }

    private enum CodingKeys: String, CodingKey {
        case device
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(Device.self, forKey: .device)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
    }
}

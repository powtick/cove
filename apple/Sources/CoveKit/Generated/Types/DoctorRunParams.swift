// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DoctorRunParams: Codable, Hashable, Sendable {
    public var device: String?
    public var fix: Bool?

    public init(device: String? = nil, fix: Bool? = nil) {
        self.device = device
        self.fix = fix
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case fix
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decodeIfPresent(String.self, forKey: .device)
        self.fix = try c.decodeIfPresent(Bool.self, forKey: .fix)
        if let v = self.device {
            if v.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.device, forKey: .device)
        try c.encodeIfPresent(self.fix, forKey: .fix)
    }
}

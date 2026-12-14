// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct AgentInstallParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var device: String
    public var agent: String

    public init(requestID: String, device: String, agent: String) {
        self.requestID = requestID
        self.device = device
        self.agent = agent
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case device
        case agent
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.device = try c.decode(String.self, forKey: .device)
        self.agent = try c.decode(String.self, forKey: .agent)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.agent, forKey: .agent)
    }
}

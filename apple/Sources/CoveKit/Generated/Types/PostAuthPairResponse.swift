// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// The client's long-lived credential; the code is used up.
public struct PostAuthPairResponse: Codable, Hashable, Sendable {
    public var credential: String
    public var clientID: String
    public var deviceID: String

    public init(credential: String, clientID: String, deviceID: String) {
        self.credential = credential
        self.clientID = clientID
        self.deviceID = deviceID
    }

    private enum CodingKeys: String, CodingKey {
        case credential
        case clientID = "client_id"
        case deviceID = "device_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.credential = try c.decode(String.self, forKey: .credential)
        self.clientID = try c.decode(String.self, forKey: .clientID)
        self.deviceID = try c.decode(String.self, forKey: .deviceID)
        if self.clientID.utf16.count < 1 { throw schemaViolation("client_id must have at least 1 characters", at: c.codingPath + [CodingKeys.clientID]) }
        if self.deviceID.utf16.count < 1 { throw schemaViolation("device_id must have at least 1 characters", at: c.codingPath + [CodingKeys.deviceID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.credential, forKey: .credential)
        try c.encode(self.clientID, forKey: .clientID)
        try c.encode(self.deviceID, forKey: .deviceID)
    }
}

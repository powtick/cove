// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PushRegisterParams: Codable, Hashable, Sendable {
    public var token: String
    public var environment: PushRegisterParams.Environment
    /// X25519 public key, base64.
    public var publicKey: String
    public var keyID: String

    public init(token: String, environment: PushRegisterParams.Environment, publicKey: String, keyID: String) {
        self.token = token
        self.environment = environment
        self.publicKey = publicKey
        self.keyID = keyID
    }

    private enum CodingKeys: String, CodingKey {
        case token
        case environment
        case publicKey = "public_key"
        case keyID = "key_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.token = try c.decode(String.self, forKey: .token)
        self.environment = try c.decode(PushRegisterParams.Environment.self, forKey: .environment)
        self.publicKey = try c.decode(String.self, forKey: .publicKey)
        self.keyID = try c.decode(String.self, forKey: .keyID)
        if self.token.utf16.count > 512 { throw schemaViolation("token must have at most 512 characters", at: c.codingPath + [CodingKeys.token]) }
        if self.keyID.utf16.count < 1 { throw schemaViolation("key_id must have at least 1 characters", at: c.codingPath + [CodingKeys.keyID]) }
        if self.keyID.utf16.count > 64 { throw schemaViolation("key_id must have at most 64 characters", at: c.codingPath + [CodingKeys.keyID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.token, forKey: .token)
        try c.encode(self.environment, forKey: .environment)
        try c.encode(self.publicKey, forKey: .publicKey)
        try c.encode(self.keyID, forKey: .keyID)
    }

    public enum Environment: String, Codable, Hashable, Sendable, CaseIterable {
        case production
        case sandbox
    }
}

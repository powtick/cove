// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PushMessage: Codable, Hashable, Sendable {
    public var domain: String
    public var session: String
    public var request: String
    public var occurrence: String
    public var id: String
    public var kind: PushKind
    public var action: PushMessage.Action
    public var previousID: String?
    public var keyID: String
    public var sealed: PushMessage.Sealed?

    public init(
        domain: String,
        session: String,
        request: String,
        occurrence: String,
        id: String,
        kind: PushKind,
        action: PushMessage.Action,
        previousID: String? = nil,
        keyID: String,
        sealed: PushMessage.Sealed? = nil
    ) {
        self.domain = domain
        self.session = session
        self.request = request
        self.occurrence = occurrence
        self.id = id
        self.kind = kind
        self.action = action
        self.previousID = previousID
        self.keyID = keyID
        self.sealed = sealed
    }

    private enum CodingKeys: String, CodingKey {
        case domain
        case session
        case request
        case occurrence
        case id
        case kind
        case action
        case previousID = "previous_id"
        case keyID = "key_id"
        case sealed
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.domain = try c.decode(String.self, forKey: .domain)
        self.session = try c.decode(String.self, forKey: .session)
        self.request = try c.decode(String.self, forKey: .request)
        self.occurrence = try c.decode(String.self, forKey: .occurrence)
        self.id = try c.decode(String.self, forKey: .id)
        self.kind = try c.decode(PushKind.self, forKey: .kind)
        self.action = try c.decode(PushMessage.Action.self, forKey: .action)
        self.previousID = try c.decodeIfPresent(String.self, forKey: .previousID)
        self.keyID = try c.decode(String.self, forKey: .keyID)
        self.sealed = try c.decodeIfPresent(PushMessage.Sealed.self, forKey: .sealed)
        if self.domain.utf16.count < 1 { throw schemaViolation("domain must have at least 1 characters", at: c.codingPath + [CodingKeys.domain]) }
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.request.utf16.count < 1 { throw schemaViolation("request must have at least 1 characters", at: c.codingPath + [CodingKeys.request]) }
        if self.occurrence.utf16.count < 1 { throw schemaViolation("occurrence must have at least 1 characters", at: c.codingPath + [CodingKeys.occurrence]) }
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if let v = self.previousID {
            if v.utf16.count < 1 { throw schemaViolation("previous_id must have at least 1 characters", at: c.codingPath + [CodingKeys.previousID]) }
        }
        if self.keyID.utf16.count < 1 { throw schemaViolation("key_id must have at least 1 characters", at: c.codingPath + [CodingKeys.keyID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.domain, forKey: .domain)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.request, forKey: .request)
        try c.encode(self.occurrence, forKey: .occurrence)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.action, forKey: .action)
        try c.encodeIfPresent(self.previousID, forKey: .previousID)
        try c.encode(self.keyID, forKey: .keyID)
        try c.encodeIfPresent(self.sealed, forKey: .sealed)
    }

    public enum Action: String, Codable, Hashable, Sendable, CaseIterable {
        case posted
        case updated
        case withdrawn
    }

    public struct Sealed: Codable, Hashable, Sendable {
        public var ephemeralKey: String
        public var salt: String
        public var nonce: String
        public var ciphertext: String

        public init(ephemeralKey: String, salt: String, nonce: String, ciphertext: String) {
            self.ephemeralKey = ephemeralKey
            self.salt = salt
            self.nonce = nonce
            self.ciphertext = ciphertext
        }

        private enum CodingKeys: String, CodingKey {
            case ephemeralKey = "ephemeral_key"
            case salt
            case nonce
            case ciphertext
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.ephemeralKey = try c.decode(String.self, forKey: .ephemeralKey)
            self.salt = try c.decode(String.self, forKey: .salt)
            self.nonce = try c.decode(String.self, forKey: .nonce)
            self.ciphertext = try c.decode(String.self, forKey: .ciphertext)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.ephemeralKey, forKey: .ephemeralKey)
            try c.encode(self.salt, forKey: .salt)
            try c.encode(self.nonce, forKey: .nonce)
            try c.encode(self.ciphertext, forKey: .ciphertext)
        }
    }
}

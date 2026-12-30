// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Where a connect link points: enough to reach the hub and pin its key, and the one-time code to
/// pair; nothing that signs in.
public struct ConnectTarget: Codable, Hashable, Sendable {
    public var hubID: String
    /// Hub addresses (`host:port`). With lan_first, give the first address a head start. Otherwise
    /// try all addresses in parallel.
    public var addrs: [String]
    public var lanFirst: Bool?
    /// SHA-256 of the hub certificate's public key (SPKI), standard base64; clients and nodes pin
    /// it.
    public var fingerprint: String
    /// The one-time pairing code; absent in a link that only locates the hub (`cove hub status`).
    public var code: String?

    public init(hubID: String, addrs: [String], lanFirst: Bool? = nil, fingerprint: String, code: String? = nil) {
        self.hubID = hubID
        self.addrs = addrs
        self.lanFirst = lanFirst
        self.fingerprint = fingerprint
        self.code = code
    }

    private enum CodingKeys: String, CodingKey {
        case hubID = "hub_id"
        case addrs
        case lanFirst = "lan_first"
        case fingerprint
        case code
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.hubID = try c.decode(String.self, forKey: .hubID)
        self.addrs = try c.decode([String].self, forKey: .addrs)
        self.lanFirst = try c.decodeIfPresent(Bool.self, forKey: .lanFirst)
        self.fingerprint = try c.decode(String.self, forKey: .fingerprint)
        self.code = try c.decodeIfPresent(String.self, forKey: .code)
        if self.hubID.utf16.count < 1 { throw schemaViolation("hub_id must have at least 1 characters", at: c.codingPath + [CodingKeys.hubID]) }
        if self.addrs.count < 1 { throw schemaViolation("addrs must have at least 1 elements", at: c.codingPath + [CodingKeys.addrs]) }
        for e0 in self.addrs {
            if e0.utf16.count < 1 { throw schemaViolation("addrs elements must have at least 1 characters", at: c.codingPath + [CodingKeys.addrs]) }
        }
        if let v = self.code {
            if v.utf16.count < 1 { throw schemaViolation("code must have at least 1 characters", at: c.codingPath + [CodingKeys.code]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.hubID, forKey: .hubID)
        try c.encode(self.addrs, forKey: .addrs)
        try c.encodeIfPresent(self.lanFirst, forKey: .lanFirst)
        try c.encode(self.fingerprint, forKey: .fingerprint)
        try c.encodeIfPresent(self.code, forKey: .code)
    }
}

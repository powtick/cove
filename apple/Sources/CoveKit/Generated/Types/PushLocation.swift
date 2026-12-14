// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PushLocation: Codable, Hashable, Sendable {
    public var domain: String
    public var session: String
    public var request: String
    public var occurrence: String

    public init(domain: String, session: String, request: String, occurrence: String) {
        self.domain = domain
        self.session = session
        self.request = request
        self.occurrence = occurrence
    }

    private enum CodingKeys: String, CodingKey {
        case domain
        case session
        case request
        case occurrence
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.domain = try c.decode(String.self, forKey: .domain)
        self.session = try c.decode(String.self, forKey: .session)
        self.request = try c.decode(String.self, forKey: .request)
        self.occurrence = try c.decode(String.self, forKey: .occurrence)
        if self.domain.utf16.count < 1 { throw schemaViolation("domain must have at least 1 characters", at: c.codingPath + [CodingKeys.domain]) }
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.request.utf16.count < 1 { throw schemaViolation("request must have at least 1 characters", at: c.codingPath + [CodingKeys.request]) }
        if self.occurrence.utf16.count < 1 { throw schemaViolation("occurrence must have at least 1 characters", at: c.codingPath + [CodingKeys.occurrence]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.domain, forKey: .domain)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.request, forKey: .request)
        try c.encode(self.occurrence, forKey: .occurrence)
    }
}

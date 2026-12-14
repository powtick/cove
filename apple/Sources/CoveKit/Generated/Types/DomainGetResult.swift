// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DomainGetResult: Codable, Hashable, Sendable {
    public var domain: Domain
    public var cursor: Cursor

    public init(domain: Domain, cursor: Cursor) {
        self.domain = domain
        self.cursor = cursor
    }

    private enum CodingKeys: String, CodingKey {
        case domain
        case cursor
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.domain = try c.decode(Domain.self, forKey: .domain)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.domain, forKey: .domain)
        try c.encode(self.cursor, forKey: .cursor)
    }
}

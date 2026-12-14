// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct DomainUpdateSettingsResult: Codable, Hashable, Sendable {
    public var domain: Domain

    public init(domain: Domain) {
        self.domain = domain
    }

    private enum CodingKeys: String, CodingKey {
        case domain
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.domain = try c.decode(Domain.self, forKey: .domain)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.domain, forKey: .domain)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelListParams: Codable, Hashable, Sendable {
    /// `next` of the previous page.
    public var after: String?
    /// Default 50, at most 200.
    public var limit: Int?
    public var provider: String?

    public init(after: String? = nil, limit: Int? = nil, provider: String? = nil) {
        self.after = after
        self.limit = limit
        self.provider = provider
    }

    private enum CodingKeys: String, CodingKey {
        case after
        case limit
        case provider
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.after = try c.decodeIfPresent(String.self, forKey: .after)
        self.limit = try c.decodeIfPresent(Int.self, forKey: .limit)
        self.provider = try c.decodeIfPresent(String.self, forKey: .provider)
        if let v = self.limit {
            if v < 1 { throw schemaViolation("limit must be at least 1", at: c.codingPath + [CodingKeys.limit]) }
            if v > 200 { throw schemaViolation("limit must be at most 200", at: c.codingPath + [CodingKeys.limit]) }
        }
        if let v = self.provider {
            if v.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.after, forKey: .after)
        try c.encodeIfPresent(self.limit, forKey: .limit)
        try c.encodeIfPresent(self.provider, forKey: .provider)
    }
}

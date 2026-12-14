// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Domain setting `connection`.
public struct ConnectionSettings: Codable, Hashable, Sendable {
    /// Largest plain-file attachment; images follow the agent's limit.
    public var attachmentMaxBytes: Int

    public init(attachmentMaxBytes: Int) {
        self.attachmentMaxBytes = attachmentMaxBytes
    }

    private enum CodingKeys: String, CodingKey {
        case attachmentMaxBytes = "attachment_max_bytes"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.attachmentMaxBytes = try c.decode(Int.self, forKey: .attachmentMaxBytes)
        if self.attachmentMaxBytes < 1 { throw schemaViolation("attachment_max_bytes must be at least 1", at: c.codingPath + [CodingKeys.attachmentMaxBytes]) }
        if self.attachmentMaxBytes > 9007199254740991 { throw schemaViolation("attachment_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.attachmentMaxBytes]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.attachmentMaxBytes, forKey: .attachmentMaxBytes)
    }
}

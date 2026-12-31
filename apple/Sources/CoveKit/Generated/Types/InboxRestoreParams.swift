// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct InboxRestoreParams: Codable, Hashable, Sendable {
    public var entry: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(entry: String, version: Int) {
        self.entry = entry
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case entry
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.entry = try c.decode(String.self, forKey: .entry)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.entry.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.entry, forKey: .entry)
        try c.encode(self.version, forKey: .version)
    }
}

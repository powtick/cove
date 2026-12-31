// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct InboxDoneParams: Codable, Hashable, Sendable {
    public var entry: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int?
    /// The last event seen when opening a plugin card, instead of the list row version.
    public var through: String?

    public init(entry: String, version: Int? = nil, through: String? = nil) {
        self.entry = entry
        self.version = version
        self.through = through
    }

    private enum CodingKeys: String, CodingKey {
        case entry
        case version
        case through
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.entry = try c.decode(String.self, forKey: .entry)
        self.version = try c.decodeIfPresent(Int.self, forKey: .version)
        self.through = try c.decodeIfPresent(String.self, forKey: .through)
        if self.entry.utf16.count < 1 { throw schemaViolation("entry must have at least 1 characters", at: c.codingPath + [CodingKeys.entry]) }
        if let v = self.version {
            if v < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
            if v > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
        }
        if let v = self.through {
            if v.utf16.count < 1 { throw schemaViolation("through must have at least 1 characters", at: c.codingPath + [CodingKeys.through]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.entry, forKey: .entry)
        try c.encodeIfPresent(self.version, forKey: .version)
        try c.encodeIfPresent(self.through, forKey: .through)
    }
}

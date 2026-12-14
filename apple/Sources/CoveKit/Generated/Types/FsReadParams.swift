// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsReadParams: Codable, Hashable, Sendable {
    public var session: String
    /// Absolute path on the node.
    public var path: String
    public var offset: Int?
    public var length: Int?

    public init(session: String, path: String, offset: Int? = nil, length: Int? = nil) {
        self.session = session
        self.path = path
        self.offset = offset
        self.length = length
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case path
        case offset
        case length
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.path = try c.decode(String.self, forKey: .path)
        self.offset = try c.decodeIfPresent(Int.self, forKey: .offset)
        self.length = try c.decodeIfPresent(Int.self, forKey: .length)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        if let v = self.offset {
            if v < 0 { throw schemaViolation("offset must be at least 0", at: c.codingPath + [CodingKeys.offset]) }
            if v > 9007199254740991 { throw schemaViolation("offset must be at most 9007199254740991", at: c.codingPath + [CodingKeys.offset]) }
        }
        if let v = self.length {
            if v < 1 { throw schemaViolation("length must be at least 1", at: c.codingPath + [CodingKeys.length]) }
            if v > 9007199254740991 { throw schemaViolation("length must be at most 9007199254740991", at: c.codingPath + [CodingKeys.length]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.offset, forKey: .offset)
        try c.encodeIfPresent(self.length, forKey: .length)
    }
}

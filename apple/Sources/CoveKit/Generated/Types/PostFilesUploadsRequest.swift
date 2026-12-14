// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PostFilesUploadsRequest: Codable, Hashable, Sendable {
    public var name: String
    public var mime: String
    public var size: Int

    public init(name: String, mime: String, size: Int) {
        self.name = name
        self.mime = mime
        self.size = size
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case mime
        case size
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.mime = try c.decode(String.self, forKey: .mime)
        self.size = try c.decode(Int.self, forKey: .size)
        if self.size < 0 { throw schemaViolation("size must be at least 0", at: c.codingPath + [CodingKeys.size]) }
        if self.size > 9007199254740991 { throw schemaViolation("size must be at most 9007199254740991", at: c.codingPath + [CodingKeys.size]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.mime, forKey: .mime)
        try c.encode(self.size, forKey: .size)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsReadResult: Codable, Hashable, Sendable {
    public var contentBase64: Data
    public var totalBytes: Int
    /// sha256 of the file's content.
    public var version: String
    public var binary: Bool
    public var editable: Bool
    public var eof: Bool

    public init(contentBase64: Data, totalBytes: Int, version: String, binary: Bool, editable: Bool, eof: Bool) {
        self.contentBase64 = contentBase64
        self.totalBytes = totalBytes
        self.version = version
        self.binary = binary
        self.editable = editable
        self.eof = eof
    }

    private enum CodingKeys: String, CodingKey {
        case contentBase64 = "content_base64"
        case totalBytes = "total_bytes"
        case version
        case binary
        case editable
        case eof
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.contentBase64 = try c.decodeBase64(forKey: .contentBase64)
        self.totalBytes = try c.decode(Int.self, forKey: .totalBytes)
        self.version = try c.decode(String.self, forKey: .version)
        self.binary = try c.decode(Bool.self, forKey: .binary)
        self.editable = try c.decode(Bool.self, forKey: .editable)
        self.eof = try c.decode(Bool.self, forKey: .eof)
        if self.totalBytes < 0 { throw schemaViolation("total_bytes must be at least 0", at: c.codingPath + [CodingKeys.totalBytes]) }
        if self.totalBytes > 9007199254740991 { throw schemaViolation("total_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.totalBytes]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeBase64(self.contentBase64, forKey: .contentBase64)
        try c.encode(self.totalBytes, forKey: .totalBytes)
        try c.encode(self.version, forKey: .version)
        try c.encode(self.binary, forKey: .binary)
        try c.encode(self.editable, forKey: .editable)
        try c.encode(self.eof, forKey: .eof)
    }
}

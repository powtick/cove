// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsWriteChunkParams: Codable, Hashable, Sendable {
    public var session: String
    /// Absolute path on the node.
    public var path: String
    public var upload: String?
    public var totalBytes: Int
    public var offset: Int
    public var contentBase64: Data

    public init(
        session: String,
        path: String,
        upload: String? = nil,
        totalBytes: Int,
        offset: Int,
        contentBase64: Data
    ) {
        self.session = session
        self.path = path
        self.upload = upload
        self.totalBytes = totalBytes
        self.offset = offset
        self.contentBase64 = contentBase64
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case path
        case upload
        case totalBytes = "total_bytes"
        case offset
        case contentBase64 = "content_base64"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.path = try c.decode(String.self, forKey: .path)
        self.upload = try c.decodeIfPresent(String.self, forKey: .upload)
        self.totalBytes = try c.decode(Int.self, forKey: .totalBytes)
        self.offset = try c.decode(Int.self, forKey: .offset)
        self.contentBase64 = try c.decodeBase64(forKey: .contentBase64)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        if let v = self.upload {
            if v.utf16.count < 1 { throw schemaViolation("upload must have at least 1 characters", at: c.codingPath + [CodingKeys.upload]) }
        }
        if self.totalBytes <= 0 { throw schemaViolation("total_bytes must be more than 0", at: c.codingPath + [CodingKeys.totalBytes]) }
        if self.totalBytes > 9007199254740991 { throw schemaViolation("total_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.totalBytes]) }
        if self.offset < 0 { throw schemaViolation("offset must be at least 0", at: c.codingPath + [CodingKeys.offset]) }
        if self.offset > 9007199254740991 { throw schemaViolation("offset must be at most 9007199254740991", at: c.codingPath + [CodingKeys.offset]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.upload, forKey: .upload)
        try c.encode(self.totalBytes, forKey: .totalBytes)
        try c.encode(self.offset, forKey: .offset)
        try c.encodeBase64(self.contentBase64, forKey: .contentBase64)
    }
}

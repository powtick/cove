// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PostFilesUploadsResponse: Codable, Hashable, Sendable {
    public var upload: String
    public var offset: Double
    public var maxBytes: Int

    public init(upload: String, offset: Double, maxBytes: Int) {
        self.upload = upload
        self.offset = offset
        self.maxBytes = maxBytes
    }

    private enum CodingKeys: String, CodingKey {
        case upload
        case offset
        case maxBytes = "max_bytes"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.upload = try c.decode(String.self, forKey: .upload)
        self.offset = try c.decode(Double.self, forKey: .offset)
        self.maxBytes = try c.decode(Int.self, forKey: .maxBytes)
        if self.upload.utf16.count < 1 { throw schemaViolation("upload must have at least 1 characters", at: c.codingPath + [CodingKeys.upload]) }
        if self.maxBytes < 0 { throw schemaViolation("max_bytes must be at least 0", at: c.codingPath + [CodingKeys.maxBytes]) }
        if self.maxBytes > 9007199254740991 { throw schemaViolation("max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.maxBytes]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.upload, forKey: .upload)
        try c.encode(self.offset, forKey: .offset)
        try c.encode(self.maxBytes, forKey: .maxBytes)
    }
}

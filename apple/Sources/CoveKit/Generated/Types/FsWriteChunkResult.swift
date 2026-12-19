// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsWriteChunkResult: Codable, Hashable, Sendable {
    public var upload: String
    public var offset: Int

    public init(upload: String, offset: Int) {
        self.upload = upload
        self.offset = offset
    }

    private enum CodingKeys: String, CodingKey {
        case upload
        case offset
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.upload = try c.decode(String.self, forKey: .upload)
        self.offset = try c.decode(Int.self, forKey: .offset)
        if self.upload.utf16.count < 1 { throw schemaViolation("upload must have at least 1 characters", at: c.codingPath + [CodingKeys.upload]) }
        if self.offset <= 0 { throw schemaViolation("offset must be more than 0", at: c.codingPath + [CodingKeys.offset]) }
        if self.offset > 9007199254740991 { throw schemaViolation("offset must be at most 9007199254740991", at: c.codingPath + [CodingKeys.offset]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.upload, forKey: .upload)
        try c.encode(self.offset, forKey: .offset)
    }
}

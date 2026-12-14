// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsDownloadResult: Codable, Hashable, Sendable {
    public var download: String
    public var size: Int
    public var mime: String
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var expiresAt: Timestamp

    public init(download: String, size: Int, mime: String, expiresAt: Timestamp) {
        self.download = download
        self.size = size
        self.mime = mime
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey {
        case download
        case size
        case mime
        case expiresAt = "expires_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.download = try c.decode(String.self, forKey: .download)
        self.size = try c.decode(Int.self, forKey: .size)
        self.mime = try c.decode(String.self, forKey: .mime)
        self.expiresAt = try c.decode(Timestamp.self, forKey: .expiresAt)
        if self.download.utf16.count < 1 { throw schemaViolation("download must have at least 1 characters", at: c.codingPath + [CodingKeys.download]) }
        if self.size < 0 { throw schemaViolation("size must be at least 0", at: c.codingPath + [CodingKeys.size]) }
        if self.size > 9007199254740991 { throw schemaViolation("size must be at most 9007199254740991", at: c.codingPath + [CodingKeys.size]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.download, forKey: .download)
        try c.encode(self.size, forKey: .size)
        try c.encode(self.mime, forKey: .mime)
        try c.encode(self.expiresAt, forKey: .expiresAt)
    }
}

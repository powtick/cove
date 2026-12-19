// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsWriteParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var session: String
    /// Absolute path on the node.
    public var path: String
    public var text: String?
    public var upload: String?
    /// sha256 of the file's content.
    public var baseVersion: String?

    public init(
        requestID: String,
        session: String,
        path: String,
        text: String? = nil,
        upload: String? = nil,
        baseVersion: String?
    ) {
        self.requestID = requestID
        self.session = session
        self.path = path
        self.text = text
        self.upload = upload
        self.baseVersion = baseVersion
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case session
        case path
        case text
        case upload
        case baseVersion = "base_version"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.session = try c.decode(String.self, forKey: .session)
        self.path = try c.decode(String.self, forKey: .path)
        self.text = try c.decodeIfPresent(String.self, forKey: .text)
        self.upload = try c.decodeIfPresent(String.self, forKey: .upload)
        self.baseVersion = try c.decodeNullable(String.self, forKey: .baseVersion)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        if let v = self.upload {
            if v.utf16.count < 1 { throw schemaViolation("upload must have at least 1 characters", at: c.codingPath + [CodingKeys.upload]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.text, forKey: .text)
        try c.encodeIfPresent(self.upload, forKey: .upload)
        try c.encodeNullable(self.baseVersion, forKey: .baseVersion)
    }
}

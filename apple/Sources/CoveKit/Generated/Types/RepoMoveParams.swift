// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RepoMoveParams: Codable, Hashable, Sendable {
    public var workspace: String
    public var before: String?

    public init(workspace: String, before: String? = nil) {
        self.workspace = workspace
        self.before = before
    }

    private enum CodingKeys: String, CodingKey {
        case workspace
        case before
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        self.before = try c.decodeIfPresent(String.self, forKey: .before)
        if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
        if let v = self.before {
            if v.utf16.count < 1 { throw schemaViolation("before must have at least 1 characters", at: c.codingPath + [CodingKeys.before]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.before, forKey: .before)
    }
}

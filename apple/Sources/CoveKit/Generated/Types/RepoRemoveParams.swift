// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RepoRemoveParams: Codable, Hashable, Sendable {
    public var workspace: String

    public init(workspace: String) {
        self.workspace = workspace
    }

    private enum CodingKeys: String, CodingKey {
        case workspace
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.workspace, forKey: .workspace)
    }
}

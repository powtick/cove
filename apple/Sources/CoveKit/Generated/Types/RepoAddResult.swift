// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RepoAddResult: Codable, Hashable, Sendable {
    public var workspace: CoveWorkspace

    public init(workspace: CoveWorkspace) {
        self.workspace = workspace
    }

    private enum CodingKeys: String, CodingKey {
        case workspace
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.workspace = try c.decode(CoveWorkspace.self, forKey: .workspace)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.workspace, forKey: .workspace)
    }
}

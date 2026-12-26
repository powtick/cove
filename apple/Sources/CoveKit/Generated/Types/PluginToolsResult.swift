// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginToolsResult: Codable, Hashable, Sendable {
    public var revision: String
    public var tools: [PluginToolEntry]

    public init(revision: String, tools: [PluginToolEntry]) {
        self.revision = revision
        self.tools = tools
    }

    private enum CodingKeys: String, CodingKey {
        case revision
        case tools
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.revision = try c.decode(String.self, forKey: .revision)
        self.tools = try c.decode([PluginToolEntry].self, forKey: .tools)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.revision, forKey: .revision)
        try c.encode(self.tools, forKey: .tools)
    }
}

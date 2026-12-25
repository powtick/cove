// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLink: Codable, Hashable, Sendable {
    public var label: String
    public var url: String

    public init(label: String, url: String) {
        self.label = label
        self.url = url
    }

    private enum CodingKeys: String, CodingKey {
        case label
        case url
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.label = try c.decode(String.self, forKey: .label)
        self.url = try c.decode(String.self, forKey: .url)
        if self.label.utf16.count < 1 { throw schemaViolation("label must have at least 1 characters", at: c.codingPath + [CodingKeys.label]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.label, forKey: .label)
        try c.encode(self.url, forKey: .url)
    }
}

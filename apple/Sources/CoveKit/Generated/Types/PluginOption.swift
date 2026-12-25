// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginOption: Codable, Hashable, Sendable {
    public var value: String
    public var label: String

    public init(value: String, label: String) {
        self.value = value
        self.label = label
    }

    private enum CodingKeys: String, CodingKey {
        case value
        case label
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.value = try c.decode(String.self, forKey: .value)
        self.label = try c.decode(String.self, forKey: .label)
        if self.value.utf16.count < 1 { throw schemaViolation("value must have at least 1 characters", at: c.codingPath + [CodingKeys.value]) }
        if self.label.utf16.count < 1 { throw schemaViolation("label must have at least 1 characters", at: c.codingPath + [CodingKeys.label]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.value, forKey: .value)
        try c.encode(self.label, forKey: .label)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLibraryFile: Codable, Hashable, Sendable {
    public var schema: Double
    public var name: String

    public init(schema: Double, name: String) {
        self.schema = schema
        self.name = name
    }

    private enum CodingKeys: String, CodingKey {
        case schema
        case name
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.schema = try c.decode(Double.self, forKey: .schema)
        self.name = try c.decode(String.self, forKey: .name)
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if self.name.utf16.count > 200 { throw schemaViolation("name must have at most 200 characters", at: c.codingPath + [CodingKeys.name]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.schema, forKey: .schema)
        try c.encode(self.name, forKey: .name)
    }
}

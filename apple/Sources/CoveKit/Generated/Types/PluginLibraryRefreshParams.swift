// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLibraryRefreshParams: Codable, Hashable, Sendable {
    public var library: String

    public init(library: String) {
        self.library = library
    }

    private enum CodingKeys: String, CodingKey {
        case library
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.library = try c.decode(String.self, forKey: .library)
        if self.library.utf16.count < 1 { throw schemaViolation("library must have at least 1 characters", at: c.codingPath + [CodingKeys.library]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.library, forKey: .library)
    }
}

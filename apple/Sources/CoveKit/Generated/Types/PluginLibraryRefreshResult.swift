// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLibraryRefreshResult: Codable, Hashable, Sendable {
    public var library: PluginLibrary

    public init(library: PluginLibrary) {
        self.library = library
    }

    private enum CodingKeys: String, CodingKey {
        case library
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.library = try c.decode(PluginLibrary.self, forKey: .library)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.library, forKey: .library)
    }
}

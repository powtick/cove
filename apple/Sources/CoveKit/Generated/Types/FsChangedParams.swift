// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsChangedParams: Codable, Hashable, Sendable {
    public var watch: String
    public var paths: [String]

    public init(watch: String, paths: [String]) {
        self.watch = watch
        self.paths = paths
    }

    private enum CodingKeys: String, CodingKey {
        case watch
        case paths
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.watch = try c.decode(String.self, forKey: .watch)
        self.paths = try c.decode([String].self, forKey: .paths)
        if self.watch.utf16.count < 1 { throw schemaViolation("watch must have at least 1 characters", at: c.codingPath + [CodingKeys.watch]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.watch, forKey: .watch)
        try c.encode(self.paths, forKey: .paths)
    }
}

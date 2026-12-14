// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsUnwatchParams: Codable, Hashable, Sendable {
    public var watch: String

    public init(watch: String) {
        self.watch = watch
    }

    private enum CodingKeys: String, CodingKey {
        case watch
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.watch = try c.decode(String.self, forKey: .watch)
        if self.watch.utf16.count < 1 { throw schemaViolation("watch must have at least 1 characters", at: c.codingPath + [CodingKeys.watch]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.watch, forKey: .watch)
    }
}

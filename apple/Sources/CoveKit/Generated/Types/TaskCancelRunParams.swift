// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskCancelRunParams: Codable, Hashable, Sendable {
    public var run: String

    public init(run: String) {
        self.run = run
    }

    private enum CodingKeys: String, CodingKey {
        case run
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.run = try c.decode(String.self, forKey: .run)
        if self.run.utf16.count < 1 { throw schemaViolation("run must have at least 1 characters", at: c.codingPath + [CodingKeys.run]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.run, forKey: .run)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskCancelRunResult: Codable, Hashable, Sendable {
    public var run: TaskRun

    public init(run: TaskRun) {
        self.run = run
    }

    private enum CodingKeys: String, CodingKey {
        case run
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.run = try c.decode(TaskRun.self, forKey: .run)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.run, forKey: .run)
    }
}

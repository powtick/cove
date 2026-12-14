// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskCreateResult: Codable, Hashable, Sendable {
    public var task: CoveTask

    public init(task: CoveTask) {
        self.task = task
    }

    private enum CodingKeys: String, CodingKey {
        case task
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.task = try c.decode(CoveTask.self, forKey: .task)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.task, forKey: .task)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskGetResult: Codable, Hashable, Sendable {
    public var task: CoveTask
    public var nextRuns: [Timestamp]

    public init(task: CoveTask, nextRuns: [Timestamp]) {
        self.task = task
        self.nextRuns = nextRuns
    }

    private enum CodingKeys: String, CodingKey {
        case task
        case nextRuns = "next_runs"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.task = try c.decode(CoveTask.self, forKey: .task)
        self.nextRuns = try c.decode([Timestamp].self, forKey: .nextRuns)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.task, forKey: .task)
        try c.encode(self.nextRuns, forKey: .nextRuns)
    }
}

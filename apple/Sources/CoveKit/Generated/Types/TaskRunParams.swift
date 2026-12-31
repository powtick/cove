// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskRunParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var task: String
    public var event: String?

    public init(requestID: String, task: String, event: String? = nil) {
        self.requestID = requestID
        self.task = task
        self.event = event
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case task
        case event
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.task = try c.decode(String.self, forKey: .task)
        self.event = try c.decodeIfPresent(String.self, forKey: .event)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        if let v = self.event {
            if v.utf16.count < 1 { throw schemaViolation("event must have at least 1 characters", at: c.codingPath + [CodingKeys.event]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.task, forKey: .task)
        try c.encodeIfPresent(self.event, forKey: .event)
    }
}

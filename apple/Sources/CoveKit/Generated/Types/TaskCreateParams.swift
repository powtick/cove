// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskCreateParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var name: String
    public var triggers: TaskTriggers
    public var action: TaskAction
    /// Runs that may go on at the same time. With 1, a run waits for the previous one.
    public var maxRunning: Int?
    /// What becomes of a due time while `max_running` runs go on: `queue` starts it once there is
    /// room, `skip` leaves it out. A run started by hand is always queued.
    public var whenFull: TaskCreateParams.WhenFull?
    /// The hub closes the session a run opened once the run succeeded, its background work is over
    /// and the user did not write in it. Only for a task that opens sessions with an agent: a
    /// terminal ends with its command.
    public var closeSession: Bool?
    /// Every run works in one session: the first opens it, later ones write to it, and resume it
    /// when it is archived. One that cannot be resumed is replaced by a new one, as after a change
    /// of what the session is started with. Needs `max_running` 1.
    public var sameSession: Bool?
    /// A run that went well is told: a notification, and an entry in the inbox. A run that failed
    /// always is. Absent: on.
    public var report: Bool?
    public var paused: Bool?

    public init(
        requestID: String,
        name: String,
        triggers: TaskTriggers,
        action: TaskAction,
        maxRunning: Int? = nil,
        whenFull: TaskCreateParams.WhenFull? = nil,
        closeSession: Bool? = nil,
        sameSession: Bool? = nil,
        report: Bool? = nil,
        paused: Bool? = nil
    ) {
        self.requestID = requestID
        self.name = name
        self.triggers = triggers
        self.action = action
        self.maxRunning = maxRunning
        self.whenFull = whenFull
        self.closeSession = closeSession
        self.sameSession = sameSession
        self.report = report
        self.paused = paused
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case name
        case triggers
        case action
        case maxRunning = "max_running"
        case whenFull = "when_full"
        case closeSession = "close_session"
        case sameSession = "same_session"
        case report
        case paused
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.name = try c.decode(String.self, forKey: .name)
        self.triggers = try c.decode(TaskTriggers.self, forKey: .triggers)
        self.action = try c.decode(TaskAction.self, forKey: .action)
        self.maxRunning = try c.decodeIfPresent(Int.self, forKey: .maxRunning)
        self.whenFull = try c.decodeIfPresent(TaskCreateParams.WhenFull.self, forKey: .whenFull)
        self.closeSession = try c.decodeIfPresent(Bool.self, forKey: .closeSession)
        self.sameSession = try c.decodeIfPresent(Bool.self, forKey: .sameSession)
        self.report = try c.decodeIfPresent(Bool.self, forKey: .report)
        self.paused = try c.decodeIfPresent(Bool.self, forKey: .paused)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.name.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
        if let v = self.maxRunning {
            if v < 1 { throw schemaViolation("max_running must be at least 1", at: c.codingPath + [CodingKeys.maxRunning]) }
            if v > 10 { throw schemaViolation("max_running must be at most 10", at: c.codingPath + [CodingKeys.maxRunning]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.triggers, forKey: .triggers)
        try c.encode(self.action, forKey: .action)
        try c.encodeIfPresent(self.maxRunning, forKey: .maxRunning)
        try c.encodeIfPresent(self.whenFull, forKey: .whenFull)
        try c.encodeIfPresent(self.closeSession, forKey: .closeSession)
        try c.encodeIfPresent(self.sameSession, forKey: .sameSession)
        try c.encodeIfPresent(self.report, forKey: .report)
        try c.encodeIfPresent(self.paused, forKey: .paused)
    }

    /// What becomes of a due time while `max_running` runs go on: `queue` starts it once there is
    /// room, `skip` leaves it out. A run started by hand is always queued.
    public enum WhenFull: String, Codable, Hashable, Sendable, CaseIterable {
        case queue
        case skip
    }
}

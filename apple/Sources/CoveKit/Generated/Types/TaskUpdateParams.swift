// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskUpdateParams: Codable, Hashable, Sendable {
    public var task: String
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String?
    /// The editor understands account restrictions and intentionally replaces them.
    public var accountSelection: Bool?
    /// Explicitly replace an event trigger or remove a topic destination.
    public var explicitChange: Bool?
    public var changes: TaskUpdateParams.Changes
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(
        task: String,
        requestID: String? = nil,
        accountSelection: Bool? = nil,
        explicitChange: Bool? = nil,
        changes: TaskUpdateParams.Changes,
        version: Int
    ) {
        self.task = task
        self.requestID = requestID
        self.accountSelection = accountSelection
        self.explicitChange = explicitChange
        self.changes = changes
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case task
        case requestID = "request_id"
        case accountSelection = "account_selection"
        case explicitChange = "explicit_change"
        case changes
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.task = try c.decode(String.self, forKey: .task)
        self.requestID = try c.decodeIfPresent(String.self, forKey: .requestID)
        self.accountSelection = try c.decodeIfPresent(Bool.self, forKey: .accountSelection)
        self.explicitChange = try c.decodeIfPresent(Bool.self, forKey: .explicitChange)
        self.changes = try c.decode(TaskUpdateParams.Changes.self, forKey: .changes)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        if let v = self.requestID {
            if v.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.task, forKey: .task)
        try c.encodeIfPresent(self.requestID, forKey: .requestID)
        try c.encodeIfPresent(self.accountSelection, forKey: .accountSelection)
        try c.encodeIfPresent(self.explicitChange, forKey: .explicitChange)
        try c.encode(self.changes, forKey: .changes)
        try c.encode(self.version, forKey: .version)
    }

    public struct Changes: Codable, Hashable, Sendable {
        public var name: String?
        public var triggers: TaskTriggers?
        public var action: TaskAction?
        /// Runs that may go on at the same time. With 1, a run waits for the previous one.
        public var maxRunning: Int?
        /// What becomes of a due time while `max_running` runs go on: `queue` starts it once there
        /// is room, `skip` leaves it out. A run started by hand is always queued.
        public var whenFull: TaskUpdateParams.Changes.WhenFull?
        /// The hub closes the session a run opened once the run succeeded, its background work is
        /// over and the user did not write in it. Only for a task that opens sessions with an
        /// agent: a terminal ends with its command.
        public var closeSession: Bool?
        /// Every run works in one session: the first opens it, later ones write to it, and resume
        /// it when it is archived. One that cannot be resumed is replaced by a new one, as after a
        /// change of what the session is started with. Needs `max_running` 1.
        public var sameSession: Bool?
        /// A run that went well is told: a notification, and an entry in the inbox. A run that
        /// failed always is. Absent: on.
        public var report: Bool?

        public init(
            name: String? = nil,
            triggers: TaskTriggers? = nil,
            action: TaskAction? = nil,
            maxRunning: Int? = nil,
            whenFull: TaskUpdateParams.Changes.WhenFull? = nil,
            closeSession: Bool? = nil,
            sameSession: Bool? = nil,
            report: Bool? = nil
        ) {
            self.name = name
            self.triggers = triggers
            self.action = action
            self.maxRunning = maxRunning
            self.whenFull = whenFull
            self.closeSession = closeSession
            self.sameSession = sameSession
            self.report = report
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case triggers
            case action
            case maxRunning = "max_running"
            case whenFull = "when_full"
            case closeSession = "close_session"
            case sameSession = "same_session"
            case report
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decodeIfPresent(String.self, forKey: .name)
            self.triggers = try c.decodeIfPresent(TaskTriggers.self, forKey: .triggers)
            self.action = try c.decodeIfPresent(TaskAction.self, forKey: .action)
            self.maxRunning = try c.decodeIfPresent(Int.self, forKey: .maxRunning)
            self.whenFull = try c.decodeIfPresent(TaskUpdateParams.Changes.WhenFull.self, forKey: .whenFull)
            self.closeSession = try c.decodeIfPresent(Bool.self, forKey: .closeSession)
            self.sameSession = try c.decodeIfPresent(Bool.self, forKey: .sameSession)
            self.report = try c.decodeIfPresent(Bool.self, forKey: .report)
            if let v = self.name {
                if v.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
            }
            if let v = self.maxRunning {
                if v < 1 { throw schemaViolation("max_running must be at least 1", at: c.codingPath + [CodingKeys.maxRunning]) }
                if v > 10 { throw schemaViolation("max_running must be at most 10", at: c.codingPath + [CodingKeys.maxRunning]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.name, forKey: .name)
            try c.encodeIfPresent(self.triggers, forKey: .triggers)
            try c.encodeIfPresent(self.action, forKey: .action)
            try c.encodeIfPresent(self.maxRunning, forKey: .maxRunning)
            try c.encodeIfPresent(self.whenFull, forKey: .whenFull)
            try c.encodeIfPresent(self.closeSession, forKey: .closeSession)
            try c.encodeIfPresent(self.sameSession, forKey: .sameSession)
            try c.encodeIfPresent(self.report, forKey: .report)
        }

        /// What becomes of a due time while `max_running` runs go on: `queue` starts it once there
        /// is room, `skip` leaves it out. A run started by hand is always queued.
        public enum WhenFull: String, Codable, Hashable, Sendable, CaseIterable {
            case queue
            case skip
        }
    }
}

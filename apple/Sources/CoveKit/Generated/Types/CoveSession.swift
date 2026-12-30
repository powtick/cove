// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One entry of `_cove/session/list`.
public struct CoveSession: Codable, Hashable, Sendable {
    public var summary: SessionSummary
    public var background: CoveSession.Background?
    public var device: String
    public var createdBy: CoveActor
    /// The scheduled task run that opened it.
    public var origin: CoveSession.Origin?
    public var service: String?
    /// The directory it was opened in.
    public var worktree: CoveSession.WorktreeSession?
    /// The worktree's branch was deleted.
    public var branchGone: Bool
    /// Opened or resumed; active sessions are listed by it.
    public var openedAt: Timestamp
    /// Archived sessions are listed by it, newest first.
    public var archivedAt: Timestamp?
    /// How far the caller has seen; later activity makes it “to review”.
    public var seenAt: Timestamp?
    public var pendingSwitch: PendingSwitch?
    /// Topic whose home this session runs in, including dissolved topics.
    public var homeTopic: String?
    /// Current topic name or last name at dissolution.
    public var homeName: String?
    /// The topic it is in. One that is not in `topic/list` any more counts as none.
    public var topic: String?
    /// The session that took over from it as the main one of its topic.
    public var replacedBy: String?

    public init(
        summary: SessionSummary,
        background: CoveSession.Background? = nil,
        device: String,
        createdBy: CoveActor,
        origin: CoveSession.Origin? = nil,
        service: String? = nil,
        worktree: CoveSession.WorktreeSession? = nil,
        branchGone: Bool,
        openedAt: Timestamp,
        archivedAt: Timestamp? = nil,
        seenAt: Timestamp? = nil,
        pendingSwitch: PendingSwitch? = nil,
        homeTopic: String? = nil,
        homeName: String? = nil,
        topic: String? = nil,
        replacedBy: String? = nil
    ) {
        self.summary = summary
        self.background = background
        self.device = device
        self.createdBy = createdBy
        self.origin = origin
        self.service = service
        self.worktree = worktree
        self.branchGone = branchGone
        self.openedAt = openedAt
        self.archivedAt = archivedAt
        self.seenAt = seenAt
        self.pendingSwitch = pendingSwitch
        self.homeTopic = homeTopic
        self.homeName = homeName
        self.topic = topic
        self.replacedBy = replacedBy
    }

    private enum CodingKeys: String, CodingKey {
        case summary
        case background
        case device
        case createdBy = "created_by"
        case origin
        case service
        case worktree
        case branchGone = "branch_gone"
        case openedAt = "opened_at"
        case archivedAt = "archived_at"
        case seenAt = "seen_at"
        case pendingSwitch = "pending_switch"
        case homeTopic = "home_topic"
        case homeName = "home_name"
        case topic
        case replacedBy = "replaced_by"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.summary = try c.decode(SessionSummary.self, forKey: .summary)
        self.background = try c.decodeIfPresent(CoveSession.Background.self, forKey: .background)
        self.device = try c.decode(String.self, forKey: .device)
        self.createdBy = try c.decode(CoveActor.self, forKey: .createdBy)
        self.origin = try c.decodeIfPresent(CoveSession.Origin.self, forKey: .origin)
        self.service = try c.decodeIfPresent(String.self, forKey: .service)
        self.worktree = try c.decodeIfPresent(CoveSession.WorktreeSession.self, forKey: .worktree)
        self.branchGone = try c.decode(Bool.self, forKey: .branchGone)
        self.openedAt = try c.decode(Timestamp.self, forKey: .openedAt)
        self.archivedAt = try c.decodeIfPresent(Timestamp.self, forKey: .archivedAt)
        self.seenAt = try c.decodeIfPresent(Timestamp.self, forKey: .seenAt)
        self.pendingSwitch = try c.decodeIfPresent(PendingSwitch.self, forKey: .pendingSwitch)
        self.homeTopic = try c.decodeIfPresent(String.self, forKey: .homeTopic)
        self.homeName = try c.decodeIfPresent(String.self, forKey: .homeName)
        self.topic = try c.decodeIfPresent(String.self, forKey: .topic)
        self.replacedBy = try c.decodeIfPresent(String.self, forKey: .replacedBy)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if let v = self.service {
            if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
        }
        if let v = self.homeTopic {
            if v.utf16.count < 1 { throw schemaViolation("home_topic must have at least 1 characters", at: c.codingPath + [CodingKeys.homeTopic]) }
        }
        if let v = self.topic {
            if v.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
        }
        if let v = self.replacedBy {
            if v.utf16.count < 1 { throw schemaViolation("replaced_by must have at least 1 characters", at: c.codingPath + [CodingKeys.replacedBy]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.summary, forKey: .summary)
        try c.encodeIfPresent(self.background, forKey: .background)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.createdBy, forKey: .createdBy)
        try c.encodeIfPresent(self.origin, forKey: .origin)
        try c.encodeIfPresent(self.service, forKey: .service)
        try c.encodeIfPresent(self.worktree, forKey: .worktree)
        try c.encode(self.branchGone, forKey: .branchGone)
        try c.encode(self.openedAt, forKey: .openedAt)
        try c.encodeIfPresent(self.archivedAt, forKey: .archivedAt)
        try c.encodeIfPresent(self.seenAt, forKey: .seenAt)
        try c.encodeIfPresent(self.pendingSwitch, forKey: .pendingSwitch)
        try c.encodeIfPresent(self.homeTopic, forKey: .homeTopic)
        try c.encodeIfPresent(self.homeName, forKey: .homeName)
        try c.encodeIfPresent(self.topic, forKey: .topic)
        try c.encodeIfPresent(self.replacedBy, forKey: .replacedBy)
    }

    public struct Background: Codable, Hashable, Sendable {
        /// Known unfinished top-level items, including foreground sub-agents.
        public var count: Int
        /// Waiting for an agent interaction, otherwise running while any outer item is live,
        /// otherwise failed if a failure is known.
        public var status: CoveSession.Background.Status?

        public init(count: Int, status: CoveSession.Background.Status? = nil) {
            self.count = count
            self.status = status
        }

        private enum CodingKeys: String, CodingKey {
            case count
            case status
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.count = try c.decode(Int.self, forKey: .count)
            self.status = try c.decodeIfPresent(CoveSession.Background.Status.self, forKey: .status)
            if self.count < 0 { throw schemaViolation("count must be at least 0", at: c.codingPath + [CodingKeys.count]) }
            if self.count > 9007199254740991 { throw schemaViolation("count must be at most 9007199254740991", at: c.codingPath + [CodingKeys.count]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.count, forKey: .count)
            try c.encodeIfPresent(self.status, forKey: .status)
        }

        /// Waiting for an agent interaction, otherwise running while any outer item is live,
        /// otherwise failed if a failure is known.
        public enum Status: String, Codable, Hashable, Sendable, CaseIterable {
            case waiting
            case failed
            case running
        }
    }

    /// The scheduled task run that opened it.
    public struct Origin: Codable, Hashable, Sendable {
        public var task: String
        public var run: String

        public init(task: String, run: String) {
            self.task = task
            self.run = run
        }

        private enum CodingKeys: String, CodingKey {
            case task
            case run
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.task = try c.decode(String.self, forKey: .task)
            self.run = try c.decode(String.self, forKey: .run)
            if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
            if self.run.utf16.count < 1 { throw schemaViolation("run must have at least 1 characters", at: c.codingPath + [CodingKeys.run]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.task, forKey: .task)
            try c.encode(self.run, forKey: .run)
        }
    }

    /// The directory it was opened in.
    public struct WorktreeSession: Codable, Hashable, Sendable {
        public var id: String
        public var path: String
        public var branch: String?

        public init(id: String, path: String, branch: String? = nil) {
            self.id = id
            self.path = path
            self.branch = branch
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case path
            case branch
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.path = try c.decode(String.self, forKey: .path)
            self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.path, forKey: .path)
            try c.encodeIfPresent(self.branch, forKey: .branch)
        }
    }
}

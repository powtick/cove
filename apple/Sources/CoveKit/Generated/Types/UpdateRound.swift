// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One round of “update everything”: the hub first, then every node that was online.
public struct UpdateRound: Codable, Hashable, Sendable {
    public var id: String
    public var version: String
    public var state: RoundState
    /// Absent when this round does not update the hub (it already runs the version).
    public var hub: UpdateTargetState?
    /// Nodes in the round (the hub is not counted).
    public var total: Int
    public var done: Int
    public var failed: Int
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var startedAt: Timestamp
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var finishedAt: Timestamp?

    public init(
        id: String,
        version: String,
        state: RoundState,
        hub: UpdateTargetState? = nil,
        total: Int,
        done: Int,
        failed: Int,
        startedAt: Timestamp,
        finishedAt: Timestamp? = nil
    ) {
        self.id = id
        self.version = version
        self.state = state
        self.hub = hub
        self.total = total
        self.done = done
        self.failed = failed
        self.startedAt = startedAt
        self.finishedAt = finishedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case version
        case state
        case hub
        case total
        case done
        case failed
        case startedAt = "started_at"
        case finishedAt = "finished_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.version = try c.decode(String.self, forKey: .version)
        self.state = try c.decode(RoundState.self, forKey: .state)
        self.hub = try c.decodeIfPresent(UpdateTargetState.self, forKey: .hub)
        self.total = try c.decode(Int.self, forKey: .total)
        self.done = try c.decode(Int.self, forKey: .done)
        self.failed = try c.decode(Int.self, forKey: .failed)
        self.startedAt = try c.decode(Timestamp.self, forKey: .startedAt)
        self.finishedAt = try c.decodeIfPresent(Timestamp.self, forKey: .finishedAt)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.total < 0 { throw schemaViolation("total must be at least 0", at: c.codingPath + [CodingKeys.total]) }
        if self.total > 9007199254740991 { throw schemaViolation("total must be at most 9007199254740991", at: c.codingPath + [CodingKeys.total]) }
        if self.done < 0 { throw schemaViolation("done must be at least 0", at: c.codingPath + [CodingKeys.done]) }
        if self.done > 9007199254740991 { throw schemaViolation("done must be at most 9007199254740991", at: c.codingPath + [CodingKeys.done]) }
        if self.failed < 0 { throw schemaViolation("failed must be at least 0", at: c.codingPath + [CodingKeys.failed]) }
        if self.failed > 9007199254740991 { throw schemaViolation("failed must be at most 9007199254740991", at: c.codingPath + [CodingKeys.failed]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.version, forKey: .version)
        try c.encode(self.state, forKey: .state)
        try c.encodeIfPresent(self.hub, forKey: .hub)
        try c.encode(self.total, forKey: .total)
        try c.encode(self.done, forKey: .done)
        try c.encode(self.failed, forKey: .failed)
        try c.encode(self.startedAt, forKey: .startedAt)
        try c.encodeIfPresent(self.finishedAt, forKey: .finishedAt)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicStartResult: Codable, Hashable, Sendable {
    public var session: Session
    public var report: Bool?
    public var firstInput: InputReceipt?
    public var worktree: Worktree?
    public var topic: SessionTopic

    public init(
        session: Session,
        report: Bool? = nil,
        firstInput: InputReceipt? = nil,
        worktree: Worktree? = nil,
        topic: SessionTopic
    ) {
        self.session = session
        self.report = report
        self.firstInput = firstInput
        self.worktree = worktree
        self.topic = topic
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case report
        case firstInput = "first_input"
        case worktree
        case topic
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(Session.self, forKey: .session)
        self.report = try c.decodeIfPresent(Bool.self, forKey: .report)
        self.firstInput = try c.decodeIfPresent(InputReceipt.self, forKey: .firstInput)
        self.worktree = try c.decodeIfPresent(Worktree.self, forKey: .worktree)
        self.topic = try c.decode(SessionTopic.self, forKey: .topic)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.report, forKey: .report)
        try c.encodeIfPresent(self.firstInput, forKey: .firstInput)
        try c.encodeIfPresent(self.worktree, forKey: .worktree)
        try c.encode(self.topic, forKey: .topic)
    }
}

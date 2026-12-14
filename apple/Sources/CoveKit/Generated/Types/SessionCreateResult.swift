// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionCreateResult: Codable, Hashable, Sendable {
    public var session: Session
    public var firstInput: InputReceipt?
    public var worktree: Worktree?

    public init(session: Session, firstInput: InputReceipt? = nil, worktree: Worktree? = nil) {
        self.session = session
        self.firstInput = firstInput
        self.worktree = worktree
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case firstInput = "first_input"
        case worktree
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(Session.self, forKey: .session)
        self.firstInput = try c.decodeIfPresent(InputReceipt.self, forKey: .firstInput)
        self.worktree = try c.decodeIfPresent(Worktree.self, forKey: .worktree)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.firstInput, forKey: .firstInput)
        try c.encodeIfPresent(self.worktree, forKey: .worktree)
    }
}

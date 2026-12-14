// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// The branch a new worktree checks out: an existing one, or a new one.
public enum WorktreeBranch: Codable, Hashable, Sendable {
    case existingBranch(ExistingBranch)
    case newBranch(NewBranch)

    /// Tries each form in order and takes the first that decodes.
    public init(from decoder: any Decoder) throws {
        if let value = try? ExistingBranch(from: decoder) {
            self = .existingBranch(value)
            return
        }
        self = .newBranch(try NewBranch(from: decoder))
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .existingBranch(let value):
            try value.encode(to: encoder)
        case .newBranch(let value):
            try value.encode(to: encoder)
        }
    }
}

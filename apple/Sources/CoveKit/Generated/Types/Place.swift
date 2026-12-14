// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Where a new session runs.
public enum Place: Codable, Hashable, Sendable {
    case worktree(String)
    case newWorktree(NewWorktree)
    case workspace(String)

    /// Tries each form in order and takes the first that decodes.
    public init(from decoder: any Decoder) throws {
        if let value = try? { () throws -> String in
            let c = try decoder.container(keyedBy: AnyCodingKey.self)
            return try c.decode(String.self, forKey: AnyCodingKey("worktree"))
        }() {
            self = .worktree(value)
            return
        }
        if let value = try? { () throws -> NewWorktree in
            let c = try decoder.container(keyedBy: AnyCodingKey.self)
            return try c.decode(NewWorktree.self, forKey: AnyCodingKey("new_worktree"))
        }() {
            self = .newWorktree(value)
            return
        }
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        self = .workspace(try c.decode(String.self, forKey: AnyCodingKey("workspace")))
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .worktree(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode(value, forKey: AnyCodingKey("worktree"))
        case .newWorktree(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode(value, forKey: AnyCodingKey("new_worktree"))
        case .workspace(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode(value, forKey: AnyCodingKey("workspace"))
        }
    }
}

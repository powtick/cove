// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum SessionLaunchProgress: Codable, Hashable, Sendable {
    case creatingSession(requestID: String)
    case creatingWorktree(SessionLaunchProgress.CreatingWorktree)
    case startingAgent(SessionLaunchProgress.StartingAgent)
    case resumingSession(requestID: String)
    /// A `stage` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `stage` of this value.
    public var stage: String {
        switch self {
        case .creatingSession: return "creating_session"
        case .creatingWorktree: return "creating_worktree"
        case .startingAgent: return "starting_agent"
        case .resumingSession: return "resuming_session"
        case .unknown(let value): return value["stage"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("stage"))
        if let known = try SessionLaunchProgress(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "creating_session":
            let value = try c.decode(String.self, forKey: AnyCodingKey("request_id"))
            if value.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [AnyCodingKey("request_id")]) }
            self = .creatingSession(requestID: value)
        case "creating_worktree":
            self = .creatingWorktree(try SessionLaunchProgress.CreatingWorktree(from: decoder))
        case "starting_agent":
            self = .startingAgent(try SessionLaunchProgress.StartingAgent(from: decoder))
        case "resuming_session":
            let value = try c.decode(String.self, forKey: AnyCodingKey("request_id"))
            if value.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [AnyCodingKey("request_id")]) }
            self = .resumingSession(requestID: value)
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .creatingSession(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("creating_session", forKey: AnyCodingKey("stage"))
            try c.encode(value, forKey: AnyCodingKey("request_id"))
        case .creatingWorktree(let value):
            try value.encode(to: encoder)
        case .startingAgent(let value):
            try value.encode(to: encoder)
        case .resumingSession(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("resuming_session", forKey: AnyCodingKey("stage"))
            try c.encode(value, forKey: AnyCodingKey("request_id"))
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct CreatingWorktree: Codable, Hashable, Sendable {
        /// Client-made UUIDv7. Repeating it with the same params returns the first result; with
        /// other params, `idempotency_mismatch`.
        public var requestID: String
        public var worktreeName: String

        public init(requestID: String, worktreeName: String) {
            self.requestID = requestID
            self.worktreeName = worktreeName
        }

        private enum CodingKeys: String, CodingKey {
            case requestID = "request_id"
            case worktreeName = "worktree_name"
            case _tag = "stage"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.requestID = try c.decode(String.self, forKey: .requestID)
            self.worktreeName = try c.decode(String.self, forKey: .worktreeName)
            if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
            if self.worktreeName.utf16.count < 1 { throw schemaViolation("worktree_name must have at least 1 characters", at: c.codingPath + [CodingKeys.worktreeName]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("creating_worktree", forKey: ._tag)
            try c.encode(self.requestID, forKey: .requestID)
            try c.encode(self.worktreeName, forKey: .worktreeName)
        }
    }

    public struct StartingAgent: Codable, Hashable, Sendable {
        /// Client-made UUIDv7. Repeating it with the same params returns the first result; with
        /// other params, `idempotency_mismatch`.
        public var requestID: String
        public var agent: String

        public init(requestID: String, agent: String) {
            self.requestID = requestID
            self.agent = agent
        }

        private enum CodingKeys: String, CodingKey {
            case requestID = "request_id"
            case agent
            case _tag = "stage"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.requestID = try c.decode(String.self, forKey: .requestID)
            self.agent = try c.decode(String.self, forKey: .agent)
            if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
            if self.agent.utf16.count < 1 { throw schemaViolation("agent must have at least 1 characters", at: c.codingPath + [CodingKeys.agent]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("starting_agent", forKey: ._tag)
            try c.encode(self.requestID, forKey: .requestID)
            try c.encode(self.agent, forKey: .agent)
        }
    }
}

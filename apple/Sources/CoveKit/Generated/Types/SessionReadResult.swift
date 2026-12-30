// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionReadResult: Codable, Hashable, Sendable {
    public var session: String
    public var turns: [SessionReadResult.TurnSessionReadResult]
    /// Opaque identifier for this wait within a delegated turn.
    public var waitingPhase: String?
    /// The recipient needs a response or can no longer receive this input.
    public var waitState: SessionReadResult.WaitState?
    public var delivery: SessionReadResult.Delivery?
    public var screen: SessionReadResult.Screen?

    public init(
        session: String,
        turns: [SessionReadResult.TurnSessionReadResult],
        waitingPhase: String? = nil,
        waitState: SessionReadResult.WaitState? = nil,
        delivery: SessionReadResult.Delivery? = nil,
        screen: SessionReadResult.Screen? = nil
    ) {
        self.session = session
        self.turns = turns
        self.waitingPhase = waitingPhase
        self.waitState = waitState
        self.delivery = delivery
        self.screen = screen
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case turns
        case waitingPhase = "waiting_phase"
        case waitState = "wait_state"
        case delivery
        case screen
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.turns = try c.decode([SessionReadResult.TurnSessionReadResult].self, forKey: .turns)
        self.waitingPhase = try c.decodeIfPresent(String.self, forKey: .waitingPhase)
        self.waitState = try c.decodeIfPresent(SessionReadResult.WaitState.self, forKey: .waitState)
        self.delivery = try c.decodeIfPresent(SessionReadResult.Delivery.self, forKey: .delivery)
        self.screen = try c.decodeIfPresent(SessionReadResult.Screen.self, forKey: .screen)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.turns, forKey: .turns)
        try c.encodeIfPresent(self.waitingPhase, forKey: .waitingPhase)
        try c.encodeIfPresent(self.waitState, forKey: .waitState)
        try c.encodeIfPresent(self.delivery, forKey: .delivery)
        try c.encodeIfPresent(self.screen, forKey: .screen)
    }

    public struct TurnSessionReadResult: Codable, Hashable, Sendable {
        public var id: String
        /// What the user wrote in this turn, in order.
        public var user: [String]
        /// What the agent answered in this turn, in order.
        public var replies: [String]

        public init(id: String, user: [String], replies: [String]) {
            self.id = id
            self.user = user
            self.replies = replies
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case user
            case replies
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.user = try c.decode([String].self, forKey: .user)
            self.replies = try c.decode([String].self, forKey: .replies)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.user, forKey: .user)
            try c.encode(self.replies, forKey: .replies)
        }
    }

    /// The recipient needs a response or can no longer receive this input.
    public enum WaitState: String, Codable, Hashable, Sendable, CaseIterable {
        case waiting
        case exited
        case archived
    }

    public struct Delivery: Codable, Hashable, Sendable {
        public var state: InputState
        public var returned: Bool?
        public var turn: TurnStatus?
        public var pendingInputs: Int
        public var pendingInteractions: Int

        public init(
            state: InputState,
            returned: Bool? = nil,
            turn: TurnStatus? = nil,
            pendingInputs: Int,
            pendingInteractions: Int
        ) {
            self.state = state
            self.returned = returned
            self.turn = turn
            self.pendingInputs = pendingInputs
            self.pendingInteractions = pendingInteractions
        }

        private enum CodingKeys: String, CodingKey {
            case state
            case returned
            case turn
            case pendingInputs = "pending_inputs"
            case pendingInteractions = "pending_interactions"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.state = try c.decode(InputState.self, forKey: .state)
            self.returned = try c.decodeIfPresent(Bool.self, forKey: .returned)
            self.turn = try c.decodeIfPresent(TurnStatus.self, forKey: .turn)
            self.pendingInputs = try c.decode(Int.self, forKey: .pendingInputs)
            self.pendingInteractions = try c.decode(Int.self, forKey: .pendingInteractions)
            if self.pendingInputs < -9007199254740991 { throw schemaViolation("pending_inputs must be at least -9007199254740991", at: c.codingPath + [CodingKeys.pendingInputs]) }
            if self.pendingInputs > 9007199254740991 { throw schemaViolation("pending_inputs must be at most 9007199254740991", at: c.codingPath + [CodingKeys.pendingInputs]) }
            if self.pendingInteractions < -9007199254740991 { throw schemaViolation("pending_interactions must be at least -9007199254740991", at: c.codingPath + [CodingKeys.pendingInteractions]) }
            if self.pendingInteractions > 9007199254740991 { throw schemaViolation("pending_interactions must be at most 9007199254740991", at: c.codingPath + [CodingKeys.pendingInteractions]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.state, forKey: .state)
            try c.encodeIfPresent(self.returned, forKey: .returned)
            try c.encodeIfPresent(self.turn, forKey: .turn)
            try c.encode(self.pendingInputs, forKey: .pendingInputs)
            try c.encode(self.pendingInteractions, forKey: .pendingInteractions)
        }
    }

    public struct Screen: Codable, Hashable, Sendable {
        public var cols: Int
        public var rows: Int
        /// One string per row, trailing spaces trimmed.
        public var lines: [String]

        public init(cols: Int, rows: Int, lines: [String]) {
            self.cols = cols
            self.rows = rows
            self.lines = lines
        }

        private enum CodingKeys: String, CodingKey {
            case cols
            case rows
            case lines
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.cols = try c.decode(Int.self, forKey: .cols)
            self.rows = try c.decode(Int.self, forKey: .rows)
            self.lines = try c.decode([String].self, forKey: .lines)
            if self.cols < 1 { throw schemaViolation("cols must be at least 1", at: c.codingPath + [CodingKeys.cols]) }
            if self.cols > 9007199254740991 { throw schemaViolation("cols must be at most 9007199254740991", at: c.codingPath + [CodingKeys.cols]) }
            if self.rows < 1 { throw schemaViolation("rows must be at least 1", at: c.codingPath + [CodingKeys.rows]) }
            if self.rows > 9007199254740991 { throw schemaViolation("rows must be at most 9007199254740991", at: c.codingPath + [CodingKeys.rows]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.cols, forKey: .cols)
            try c.encode(self.rows, forKey: .rows)
            try c.encode(self.lines, forKey: .lines)
        }
    }
}

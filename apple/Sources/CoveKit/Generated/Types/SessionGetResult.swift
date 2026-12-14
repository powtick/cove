// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionGetResult: Codable, Hashable, Sendable {
    public var session: Session
    public var cursor: Cursor
    public var interactions: [Interaction]
    public var inputs: [PendingInput]
    public var status: SessionStatus?

    public init(
        session: Session,
        cursor: Cursor,
        interactions: [Interaction],
        inputs: [PendingInput],
        status: SessionStatus? = nil
    ) {
        self.session = session
        self.cursor = cursor
        self.interactions = interactions
        self.inputs = inputs
        self.status = status
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case cursor
        case interactions
        case inputs
        case status
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(Session.self, forKey: .session)
        self.cursor = try c.decode(Cursor.self, forKey: .cursor)
        self.interactions = try c.decode([Interaction].self, forKey: .interactions)
        self.inputs = try c.decode([PendingInput].self, forKey: .inputs)
        self.status = try c.decodeIfPresent(SessionStatus.self, forKey: .status)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.cursor, forKey: .cursor)
        try c.encode(self.interactions, forKey: .interactions)
        try c.encode(self.inputs, forKey: .inputs)
        try c.encodeIfPresent(self.status, forKey: .status)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionReportWaitParams: Codable, Hashable, Sendable {
    public var session: String
    public var inputID: String?
    public var received: String?
    /// The waiting_phase returned with the question that was printed.
    public var phase: String?

    public init(session: String, inputID: String? = nil, received: String? = nil, phase: String? = nil) {
        self.session = session
        self.inputID = inputID
        self.received = received
        self.phase = phase
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case inputID = "input_id"
        case received
        case phase
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.inputID = try c.decodeIfPresent(String.self, forKey: .inputID)
        self.received = try c.decodeIfPresent(String.self, forKey: .received)
        self.phase = try c.decodeIfPresent(String.self, forKey: .phase)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if let v = self.inputID {
            if v.utf16.count < 1 { throw schemaViolation("input_id must have at least 1 characters", at: c.codingPath + [CodingKeys.inputID]) }
        }
        if let v = self.received {
            if v.utf16.count < 1 { throw schemaViolation("received must have at least 1 characters", at: c.codingPath + [CodingKeys.received]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.inputID, forKey: .inputID)
        try c.encodeIfPresent(self.received, forKey: .received)
        try c.encodeIfPresent(self.phase, forKey: .phase)
    }
}

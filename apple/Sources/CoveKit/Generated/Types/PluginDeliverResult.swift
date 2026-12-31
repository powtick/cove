// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginDeliverResult: Codable, Hashable, Sendable {
    public var session: String
    public var inputID: String

    public init(session: String, inputID: String) {
        self.session = session
        self.inputID = inputID
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case inputID = "input_id"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(String.self, forKey: .session)
        self.inputID = try c.decode(String.self, forKey: .inputID)
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if self.inputID.utf16.count < 1 { throw schemaViolation("input_id must have at least 1 characters", at: c.codingPath + [CodingKeys.inputID]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encode(self.inputID, forKey: .inputID)
    }
}

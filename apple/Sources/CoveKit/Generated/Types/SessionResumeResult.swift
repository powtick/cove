// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionResumeResult: Codable, Hashable, Sendable {
    public var session: Session
    public var firstInput: InputReceipt?
    /// Former name when another session already claimed it.
    public var droppedName: String?

    public init(session: Session, firstInput: InputReceipt? = nil, droppedName: String? = nil) {
        self.session = session
        self.firstInput = firstInput
        self.droppedName = droppedName
    }

    private enum CodingKeys: String, CodingKey {
        case session
        case firstInput = "first_input"
        case droppedName = "dropped_name"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.session = try c.decode(Session.self, forKey: .session)
        self.firstInput = try c.decodeIfPresent(InputReceipt.self, forKey: .firstInput)
        self.droppedName = try c.decodeIfPresent(String.self, forKey: .droppedName)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.firstInput, forKey: .firstInput)
        try c.encodeIfPresent(self.droppedName, forKey: .droppedName)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskPreviewResult: Codable, Hashable, Sendable {
    public var next: [Timestamp]

    public init(next: [Timestamp]) {
        self.next = next
    }

    private enum CodingKeys: String, CodingKey {
        case next
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.next = try c.decode([Timestamp].self, forKey: .next)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.next, forKey: .next)
    }
}

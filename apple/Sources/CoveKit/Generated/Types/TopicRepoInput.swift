// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicRepoInput: Codable, Hashable, Sendable {
    public var device: String
    public var workspace: String
    public var note: String?

    public init(device: String, workspace: String, note: String? = nil) {
        self.device = device
        self.workspace = workspace
        self.note = note
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case workspace
        case note
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
        if let v = self.note {
            if v.utf16.count > 1024 { throw schemaViolation("note must have at most 1024 characters", at: c.codingPath + [CodingKeys.note]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.note, forKey: .note)
    }
}

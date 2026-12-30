// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicRepo: Codable, Hashable, Sendable {
    public var device: String
    public var workspace: String
    public var note: String?
    public var deviceName: String
    public var path: String
    public var name: String
    /// The project is no longer registered. For connectivity see Device.node.online.
    public var removed: Bool

    public init(
        device: String,
        workspace: String,
        note: String? = nil,
        deviceName: String,
        path: String,
        name: String,
        removed: Bool
    ) {
        self.device = device
        self.workspace = workspace
        self.note = note
        self.deviceName = deviceName
        self.path = path
        self.name = name
        self.removed = removed
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case workspace
        case note
        case deviceName = "device_name"
        case path
        case name
        case removed
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.workspace = try c.decode(String.self, forKey: .workspace)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
        self.deviceName = try c.decode(String.self, forKey: .deviceName)
        self.path = try c.decode(String.self, forKey: .path)
        self.name = try c.decode(String.self, forKey: .name)
        self.removed = try c.decode(Bool.self, forKey: .removed)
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
        try c.encode(self.deviceName, forKey: .deviceName)
        try c.encode(self.path, forKey: .path)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.removed, forKey: .removed)
    }
}

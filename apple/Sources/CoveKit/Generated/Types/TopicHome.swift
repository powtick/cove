// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicHome: Codable, Hashable, Sendable {
    public var device: String
    public var deviceName: String
    public var ready: Bool
    public var workspace: String?
    /// Absolute path when ready.
    public var path: String?
    /// Opaque file-panel target. Use in the session field of fs/* with the absolute path,
    /// independently of the main session.
    public var files: String?

    public init(
        device: String,
        deviceName: String,
        ready: Bool,
        workspace: String? = nil,
        path: String? = nil,
        files: String? = nil
    ) {
        self.device = device
        self.deviceName = deviceName
        self.ready = ready
        self.workspace = workspace
        self.path = path
        self.files = files
    }

    private enum CodingKeys: String, CodingKey {
        case device
        case deviceName = "device_name"
        case ready
        case workspace
        case path
        case files
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.device = try c.decode(String.self, forKey: .device)
        self.deviceName = try c.decode(String.self, forKey: .deviceName)
        self.ready = try c.decode(Bool.self, forKey: .ready)
        self.workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
        self.path = try c.decodeIfPresent(String.self, forKey: .path)
        self.files = try c.decodeIfPresent(String.self, forKey: .files)
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if let v = self.workspace {
            if v.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
        }
        if let v = self.files {
            if v.utf16.count < 1 { throw schemaViolation("files must have at least 1 characters", at: c.codingPath + [CodingKeys.files]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.deviceName, forKey: .deviceName)
        try c.encode(self.ready, forKey: .ready)
        try c.encodeIfPresent(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.path, forKey: .path)
        try c.encodeIfPresent(self.files, forKey: .files)
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginCallToolParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    /// The plugin's id or short name.
    public var plugin: String
    public var account: String?
    public var tool: String
    public var arguments: JSONObject
    /// Single-use upload batch staged by the authenticated node for this call.
    public var transfer: String?

    public init(
        requestID: String,
        plugin: String,
        account: String? = nil,
        tool: String,
        arguments: JSONObject,
        transfer: String? = nil
    ) {
        self.requestID = requestID
        self.plugin = plugin
        self.account = account
        self.tool = tool
        self.arguments = arguments
        self.transfer = transfer
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case plugin
        case account
        case tool
        case arguments
        case transfer
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.plugin = try c.decode(String.self, forKey: .plugin)
        self.account = try c.decodeIfPresent(String.self, forKey: .account)
        self.tool = try c.decode(String.self, forKey: .tool)
        self.arguments = try c.decode(JSONObject.self, forKey: .arguments)
        self.transfer = try c.decodeIfPresent(String.self, forKey: .transfer)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.plugin.utf16.count < 1 { throw schemaViolation("plugin must have at least 1 characters", at: c.codingPath + [CodingKeys.plugin]) }
        if let v = self.account {
            if v.utf16.count < 1 { throw schemaViolation("account must have at least 1 characters", at: c.codingPath + [CodingKeys.account]) }
        }
        if self.tool.utf16.count < 1 { throw schemaViolation("tool must have at least 1 characters", at: c.codingPath + [CodingKeys.tool]) }
        if let v = self.transfer {
            if v.utf16.count < 1 { throw schemaViolation("transfer must have at least 1 characters", at: c.codingPath + [CodingKeys.transfer]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.plugin, forKey: .plugin)
        try c.encodeIfPresent(self.account, forKey: .account)
        try c.encode(self.tool, forKey: .tool)
        try c.encode(self.arguments, forKey: .arguments)
        try c.encodeIfPresent(self.transfer, forKey: .transfer)
    }
}

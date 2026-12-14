// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelCreateParams: Codable, Hashable, Sendable {
    public var name: String
    public var contextWindow: Int
    public var efforts: [String]
    public var defaultEffort: String?
    public var imageInput: Bool
    /// Additional native model settings.
    public var other: String?
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var provider: String

    public init(
        name: String,
        contextWindow: Int,
        efforts: [String],
        defaultEffort: String?,
        imageInput: Bool,
        other: String? = nil,
        requestID: String,
        provider: String
    ) {
        self.name = name
        self.contextWindow = contextWindow
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.imageInput = imageInput
        self.other = other
        self.requestID = requestID
        self.provider = provider
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case contextWindow = "context_window"
        case efforts
        case defaultEffort = "default_effort"
        case imageInput = "image_input"
        case other
        case requestID = "request_id"
        case provider
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.contextWindow = try c.decode(Int.self, forKey: .contextWindow)
        self.efforts = try c.decode([String].self, forKey: .efforts)
        self.defaultEffort = try c.decodeNullable(String.self, forKey: .defaultEffort)
        self.imageInput = try c.decode(Bool.self, forKey: .imageInput)
        self.other = try c.decodeIfPresent(String.self, forKey: .other)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.provider = try c.decode(String.self, forKey: .provider)
        if self.contextWindow <= 0 { throw schemaViolation("context_window must be more than 0", at: c.codingPath + [CodingKeys.contextWindow]) }
        if self.contextWindow > 9007199254740991 { throw schemaViolation("context_window must be at most 9007199254740991", at: c.codingPath + [CodingKeys.contextWindow]) }
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.provider.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.contextWindow, forKey: .contextWindow)
        try c.encode(self.efforts, forKey: .efforts)
        try c.encodeNullable(self.defaultEffort, forKey: .defaultEffort)
        try c.encode(self.imageInput, forKey: .imageInput)
        try c.encodeIfPresent(self.other, forKey: .other)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.provider, forKey: .provider)
    }
}

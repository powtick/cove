// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ProviderModel: Codable, Hashable, Sendable {
    public var name: String
    public var contextWindow: Int
    public var efforts: [String]
    public var defaultEffort: String?
    public var imageInput: Bool
    /// Additional native model settings.
    public var other: String?
    public var id: String
    public var provider: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(
        name: String,
        contextWindow: Int,
        efforts: [String],
        defaultEffort: String?,
        imageInput: Bool,
        other: String? = nil,
        id: String,
        provider: String,
        version: Int
    ) {
        self.name = name
        self.contextWindow = contextWindow
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.imageInput = imageInput
        self.other = other
        self.id = id
        self.provider = provider
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case contextWindow = "context_window"
        case efforts
        case defaultEffort = "default_effort"
        case imageInput = "image_input"
        case other
        case id
        case provider
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.contextWindow = try c.decode(Int.self, forKey: .contextWindow)
        self.efforts = try c.decode([String].self, forKey: .efforts)
        self.defaultEffort = try c.decodeNullable(String.self, forKey: .defaultEffort)
        self.imageInput = try c.decode(Bool.self, forKey: .imageInput)
        self.other = try c.decodeIfPresent(String.self, forKey: .other)
        self.id = try c.decode(String.self, forKey: .id)
        self.provider = try c.decode(String.self, forKey: .provider)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.contextWindow <= 0 { throw schemaViolation("context_window must be more than 0", at: c.codingPath + [CodingKeys.contextWindow]) }
        if self.contextWindow > 9007199254740991 { throw schemaViolation("context_window must be at most 9007199254740991", at: c.codingPath + [CodingKeys.contextWindow]) }
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if self.provider.utf16.count < 1 { throw schemaViolation("provider must have at least 1 characters", at: c.codingPath + [CodingKeys.provider]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.contextWindow, forKey: .contextWindow)
        try c.encode(self.efforts, forKey: .efforts)
        try c.encodeNullable(self.defaultEffort, forKey: .defaultEffort)
        try c.encode(self.imageInput, forKey: .imageInput)
        try c.encodeIfPresent(self.other, forKey: .other)
        try c.encode(self.id, forKey: .id)
        try c.encode(self.provider, forKey: .provider)
        try c.encode(self.version, forKey: .version)
    }
}

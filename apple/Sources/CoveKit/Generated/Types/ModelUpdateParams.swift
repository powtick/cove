// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ModelUpdateParams: Codable, Hashable, Sendable {
    public var name: String?
    public var contextWindow: Int?
    public var efforts: [String]?
    public var defaultEffort: Patch<String>
    public var imageInput: Bool?
    /// Additional native model settings.
    public var other: String?
    public var model: String
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(
        name: String? = nil,
        contextWindow: Int? = nil,
        efforts: [String]? = nil,
        defaultEffort: Patch<String> = .absent,
        imageInput: Bool? = nil,
        other: String? = nil,
        model: String,
        version: Int
    ) {
        self.name = name
        self.contextWindow = contextWindow
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.imageInput = imageInput
        self.other = other
        self.model = model
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case contextWindow = "context_window"
        case efforts
        case defaultEffort = "default_effort"
        case imageInput = "image_input"
        case other
        case model
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decodeIfPresent(String.self, forKey: .name)
        self.contextWindow = try c.decodeIfPresent(Int.self, forKey: .contextWindow)
        self.efforts = try c.decodeIfPresent([String].self, forKey: .efforts)
        self.defaultEffort = try c.decodePatch(String.self, forKey: .defaultEffort)
        self.imageInput = try c.decodeIfPresent(Bool.self, forKey: .imageInput)
        self.other = try c.decodeIfPresent(String.self, forKey: .other)
        self.model = try c.decode(String.self, forKey: .model)
        self.version = try c.decode(Int.self, forKey: .version)
        if let v = self.contextWindow {
            if v <= 0 { throw schemaViolation("context_window must be more than 0", at: c.codingPath + [CodingKeys.contextWindow]) }
            if v > 9007199254740991 { throw schemaViolation("context_window must be at most 9007199254740991", at: c.codingPath + [CodingKeys.contextWindow]) }
        }
        if self.model.utf16.count < 1 { throw schemaViolation("model must have at least 1 characters", at: c.codingPath + [CodingKeys.model]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.name, forKey: .name)
        try c.encodeIfPresent(self.contextWindow, forKey: .contextWindow)
        try c.encodeIfPresent(self.efforts, forKey: .efforts)
        try c.encodePatch(self.defaultEffort, forKey: .defaultEffort)
        try c.encodeIfPresent(self.imageInput, forKey: .imageInput)
        try c.encodeIfPresent(self.other, forKey: .other)
        try c.encode(self.model, forKey: .model)
        try c.encode(self.version, forKey: .version)
    }
}

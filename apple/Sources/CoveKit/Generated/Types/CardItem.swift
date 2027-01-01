// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct CardItem: Codable, Hashable, Sendable {
    public var file: String?
    public var size: Int?
    public var type: String?
    public var text: String
    public var note: String?
    public var format: CardItem.Format?

    public init(
        file: String? = nil,
        size: Int? = nil,
        type: String? = nil,
        text: String,
        note: String? = nil,
        format: CardItem.Format? = nil
    ) {
        self.file = file
        self.size = size
        self.type = type
        self.text = text
        self.note = note
        self.format = format
    }

    private enum CodingKeys: String, CodingKey {
        case file
        case size
        case type
        case text
        case note
        case format
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.file = try c.decodeIfPresent(String.self, forKey: .file)
        self.size = try c.decodeIfPresent(Int.self, forKey: .size)
        self.type = try c.decodeIfPresent(String.self, forKey: .type)
        self.text = try c.decode(String.self, forKey: .text)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
        self.format = try c.decodeIfPresent(CardItem.Format.self, forKey: .format)
        if let v = self.file {
            if v.utf16.count < 1 { throw schemaViolation("file must have at least 1 characters", at: c.codingPath + [CodingKeys.file]) }
            if v.utf16.count > 128 { throw schemaViolation("file must have at most 128 characters", at: c.codingPath + [CodingKeys.file]) }
        }
        if let v = self.size {
            if v < 0 { throw schemaViolation("size must be at least 0", at: c.codingPath + [CodingKeys.size]) }
            if v > 9007199254740991 { throw schemaViolation("size must be at most 9007199254740991", at: c.codingPath + [CodingKeys.size]) }
        }
        if let v = self.type {
            if v.utf16.count > 256 { throw schemaViolation("type must have at most 256 characters", at: c.codingPath + [CodingKeys.type]) }
        }
        if self.text.utf16.count > 8192 { throw schemaViolation("text must have at most 8192 characters", at: c.codingPath + [CodingKeys.text]) }
        if let v = self.note {
            if v.utf16.count > 8192 { throw schemaViolation("note must have at most 8192 characters", at: c.codingPath + [CodingKeys.note]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.file, forKey: .file)
        try c.encodeIfPresent(self.size, forKey: .size)
        try c.encodeIfPresent(self.type, forKey: .type)
        try c.encode(self.text, forKey: .text)
        try c.encodeIfPresent(self.note, forKey: .note)
        try c.encodeIfPresent(self.format, forKey: .format)
    }

    public enum Format: String, Codable, Hashable, Sendable, CaseIterable {
        case text
        case code
    }
}

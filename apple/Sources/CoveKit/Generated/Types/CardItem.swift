// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct CardItem: Codable, Hashable, Sendable {
    public var text: String
    public var note: String?
    public var format: CardItem.Format?

    public init(text: String, note: String? = nil, format: CardItem.Format? = nil) {
        self.text = text
        self.note = note
        self.format = format
    }

    private enum CodingKeys: String, CodingKey {
        case text
        case note
        case format
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.text = try c.decode(String.self, forKey: .text)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
        self.format = try c.decodeIfPresent(CardItem.Format.self, forKey: .format)
        if self.text.utf16.count > 8192 { throw schemaViolation("text must have at most 8192 characters", at: c.codingPath + [CodingKeys.text]) }
        if let v = self.note {
            if v.utf16.count > 8192 { throw schemaViolation("note must have at most 8192 characters", at: c.codingPath + [CodingKeys.note]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.text, forKey: .text)
        try c.encodeIfPresent(self.note, forKey: .note)
        try c.encodeIfPresent(self.format, forKey: .format)
    }

    public enum Format: String, Codable, Hashable, Sendable, CaseIterable {
        case text
        case code
    }
}

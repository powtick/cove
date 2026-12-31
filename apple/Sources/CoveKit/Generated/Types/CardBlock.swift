// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum CardBlock: Codable, Hashable, Sendable {
    case fields(items: [CardField])
    case source(CardBlock.Source)
    case text(CardBlock.Text)
    case list(CardBlock.List)
    case choice(CardBlock.Choice)
    /// A `kind` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .fields: return "fields"
        case .source: return "source"
        case .text: return "text"
        case .list: return "list"
        case .choice: return "choice"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        if let known = try CardBlock(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "fields":
            let value = try c.decode([CardField].self, forKey: AnyCodingKey("items"))
            if value.count < 1 { throw schemaViolation("items must have at least 1 elements", at: c.codingPath + [AnyCodingKey("items")]) }
            if value.count > 100 { throw schemaViolation("items must have at most 100 elements", at: c.codingPath + [AnyCodingKey("items")]) }
            self = .fields(items: value)
        case "source":
            self = .source(try CardBlock.Source(from: decoder))
        case "text":
            self = .text(try CardBlock.Text(from: decoder))
        case "list":
            self = .list(try CardBlock.List(from: decoder))
        case "choice":
            self = .choice(try CardBlock.Choice(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .fields(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("fields", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("items"))
        case .source(let value):
            try value.encode(to: encoder)
        case .text(let value):
            try value.encode(to: encoder)
        case .list(let value):
            try value.encode(to: encoder)
        case .choice(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Source: Codable, Hashable, Sendable {
        public var label: String
        public var text: String
        public var from: String?
        public var at: Timestamp?

        public init(label: String, text: String, from: String? = nil, at: Timestamp? = nil) {
            self.label = label
            self.text = text
            self.from = from
            self.at = at
        }

        private enum CodingKeys: String, CodingKey {
            case label
            case text
            case from
            case at
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.label = try c.decode(String.self, forKey: .label)
            self.text = try c.decode(String.self, forKey: .text)
            self.from = try c.decodeIfPresent(String.self, forKey: .from)
            self.at = try c.decodeIfPresent(Timestamp.self, forKey: .at)
            if self.label.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
            if self.text.utf16.count > 131072 { throw schemaViolation("text must have at most 131072 characters", at: c.codingPath + [CodingKeys.text]) }
            if let v = self.from {
                if v.utf16.count > 8192 { throw schemaViolation("from must have at most 8192 characters", at: c.codingPath + [CodingKeys.from]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("source", forKey: ._tag)
            try c.encode(self.label, forKey: .label)
            try c.encode(self.text, forKey: .text)
            try c.encodeIfPresent(self.from, forKey: .from)
            try c.encodeIfPresent(self.at, forKey: .at)
        }
    }

    public struct Text: Codable, Hashable, Sendable {
        public var label: String?
        public var text: String

        public init(label: String? = nil, text: String) {
            self.label = label
            self.text = text
        }

        private enum CodingKeys: String, CodingKey {
            case label
            case text
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.label = try c.decodeIfPresent(String.self, forKey: .label)
            self.text = try c.decode(String.self, forKey: .text)
            if let v = self.label {
                if v.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
            }
            if self.text.utf16.count > 131072 { throw schemaViolation("text must have at most 131072 characters", at: c.codingPath + [CodingKeys.text]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("text", forKey: ._tag)
            try c.encodeIfPresent(self.label, forKey: .label)
            try c.encode(self.text, forKey: .text)
        }
    }

    public struct List: Codable, Hashable, Sendable {
        public var label: String?
        public var items: [CardItem]

        public init(label: String? = nil, items: [CardItem]) {
            self.label = label
            self.items = items
        }

        private enum CodingKeys: String, CodingKey {
            case label
            case items
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.label = try c.decodeIfPresent(String.self, forKey: .label)
            self.items = try c.decode([CardItem].self, forKey: .items)
            if let v = self.label {
                if v.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
            }
            if self.items.count < 1 { throw schemaViolation("items must have at least 1 elements", at: c.codingPath + [CodingKeys.items]) }
            if self.items.count > 100 { throw schemaViolation("items must have at most 100 elements", at: c.codingPath + [CodingKeys.items]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("list", forKey: ._tag)
            try c.encodeIfPresent(self.label, forKey: .label)
            try c.encode(self.items, forKey: .items)
        }
    }

    public struct Choice: Codable, Hashable, Sendable {
        public var id: String
        public var label: String
        public var multi: Bool?
        public var options: [PluginCardOption]
        public var selected: [String]
        public var minimum: Int?

        public init(
            id: String,
            label: String,
            multi: Bool? = nil,
            options: [PluginCardOption],
            selected: [String],
            minimum: Int? = nil
        ) {
            self.id = id
            self.label = label
            self.multi = multi
            self.options = options
            self.selected = selected
            self.minimum = minimum
        }

        private enum CodingKeys: String, CodingKey {
            case id
            case label
            case multi
            case options
            case selected
            case minimum
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.id = try c.decode(String.self, forKey: .id)
            self.label = try c.decode(String.self, forKey: .label)
            self.multi = try c.decodeIfPresent(Bool.self, forKey: .multi)
            self.options = try c.decode([PluginCardOption].self, forKey: .options)
            self.selected = try c.decode([String].self, forKey: .selected)
            self.minimum = try c.decodeIfPresent(Int.self, forKey: .minimum)
            if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
            if self.id.utf16.count > 128 { throw schemaViolation("id must have at most 128 characters", at: c.codingPath + [CodingKeys.id]) }
            if self.label.utf16.count > 256 { throw schemaViolation("label must have at most 256 characters", at: c.codingPath + [CodingKeys.label]) }
            if self.options.count < 1 { throw schemaViolation("options must have at least 1 elements", at: c.codingPath + [CodingKeys.options]) }
            if self.options.count > 100 { throw schemaViolation("options must have at most 100 elements", at: c.codingPath + [CodingKeys.options]) }
            for e0 in self.selected {
                if e0.utf16.count < 1 { throw schemaViolation("selected elements must have at least 1 characters", at: c.codingPath + [CodingKeys.selected]) }
                if e0.utf16.count > 128 { throw schemaViolation("selected elements must have at most 128 characters", at: c.codingPath + [CodingKeys.selected]) }
            }
            if let v = self.minimum {
                if v < -9007199254740991 { throw schemaViolation("minimum must be at least -9007199254740991", at: c.codingPath + [CodingKeys.minimum]) }
                if v > 9007199254740991 { throw schemaViolation("minimum must be at most 9007199254740991", at: c.codingPath + [CodingKeys.minimum]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("choice", forKey: ._tag)
            try c.encode(self.id, forKey: .id)
            try c.encode(self.label, forKey: .label)
            try c.encodeIfPresent(self.multi, forKey: .multi)
            try c.encode(self.options, forKey: .options)
            try c.encode(self.selected, forKey: .selected)
            try c.encodeIfPresent(self.minimum, forKey: .minimum)
        }
    }
}

// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum PluginLoginStep: Codable, Hashable, Sendable {
    case form(PluginLoginStep.Form)
    case page(PluginLoginStep.Page)
    case qr(PluginLoginStep.Qr)
    /// A `kind` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .form: return "form"
        case .page: return "page"
        case .qr: return "qr"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        if let known = try PluginLoginStep(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "form":
            self = .form(try PluginLoginStep.Form(from: decoder))
        case "page":
            self = .page(try PluginLoginStep.Page(from: decoder))
        case "qr":
            self = .qr(try PluginLoginStep.Qr(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .form(let value):
            try value.encode(to: encoder)
        case .page(let value):
            try value.encode(to: encoder)
        case .qr(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Form: Codable, Hashable, Sendable {
        public var title: String?
        public var fields: [PluginLoginField]

        public init(title: String? = nil, fields: [PluginLoginField]) {
            self.title = title
            self.fields = fields
        }

        private enum CodingKeys: String, CodingKey {
            case title
            case fields
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.title = try c.decodeIfPresent(String.self, forKey: .title)
            self.fields = try c.decode([PluginLoginField].self, forKey: .fields)
            if let v = self.title {
                if v.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
                if v.utf16.count > 200 { throw schemaViolation("title must have at most 200 characters", at: c.codingPath + [CodingKeys.title]) }
            }
            if self.fields.count < 1 { throw schemaViolation("fields must have at least 1 elements", at: c.codingPath + [CodingKeys.fields]) }
            if self.fields.count > 100 { throw schemaViolation("fields must have at most 100 elements", at: c.codingPath + [CodingKeys.fields]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("form", forKey: ._tag)
            try c.encodeIfPresent(self.title, forKey: .title)
            try c.encode(self.fields, forKey: .fields)
        }
    }

    public struct Page: Codable, Hashable, Sendable {
        public var url: String
        /// Shown next to the page, to type in there.
        public var code: String?
        /// The page gives something back: the label of the field it is pasted into.
        public var paste: String?

        public init(url: String, code: String? = nil, paste: String? = nil) {
            self.url = url
            self.code = code
            self.paste = paste
        }

        private enum CodingKeys: String, CodingKey {
            case url
            case code
            case paste
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.url = try c.decode(String.self, forKey: .url)
            self.code = try c.decodeIfPresent(String.self, forKey: .code)
            self.paste = try c.decodeIfPresent(String.self, forKey: .paste)
            if let v = self.code {
                if v.utf16.count < 1 { throw schemaViolation("code must have at least 1 characters", at: c.codingPath + [CodingKeys.code]) }
            }
            if let v = self.paste {
                if v.utf16.count < 1 { throw schemaViolation("paste must have at least 1 characters", at: c.codingPath + [CodingKeys.paste]) }
                if v.utf16.count > 200 { throw schemaViolation("paste must have at most 200 characters", at: c.codingPath + [CodingKeys.paste]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("page", forKey: ._tag)
            try c.encode(self.url, forKey: .url)
            try c.encodeIfPresent(self.code, forKey: .code)
            try c.encodeIfPresent(self.paste, forKey: .paste)
        }
    }

    public struct Qr: Codable, Hashable, Sendable {
        public var content: String
        public var hint: String?

        public init(content: String, hint: String? = nil) {
            self.content = content
            self.hint = hint
        }

        private enum CodingKeys: String, CodingKey {
            case content
            case hint
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.content = try c.decode(String.self, forKey: .content)
            self.hint = try c.decodeIfPresent(String.self, forKey: .hint)
            if self.content.utf16.count < 1 { throw schemaViolation("content must have at least 1 characters", at: c.codingPath + [CodingKeys.content]) }
            if let v = self.hint {
                if v.utf16.count < 1 { throw schemaViolation("hint must have at least 1 characters", at: c.codingPath + [CodingKeys.hint]) }
                if v.utf16.count > 200 { throw schemaViolation("hint must have at most 200 characters", at: c.codingPath + [CodingKeys.hint]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("qr", forKey: ._tag)
            try c.encode(self.content, forKey: .content)
            try c.encodeIfPresent(self.hint, forKey: .hint)
        }
    }
}

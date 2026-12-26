// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginToolResult: Codable, Hashable, Sendable {
    public var content: [PluginToolResult.Content]
    public var isError: Bool?

    public init(content: [PluginToolResult.Content], isError: Bool? = nil) {
        self.content = content
        self.isError = isError
    }

    private enum CodingKeys: String, CodingKey {
        case content
        case isError
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.content = try c.decode([PluginToolResult.Content].self, forKey: .content)
        self.isError = try c.decodeIfPresent(Bool.self, forKey: .isError)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.content, forKey: .content)
        try c.encodeIfPresent(self.isError, forKey: .isError)
    }

    public enum Content: Codable, Hashable, Sendable {
        case text(String)
        case image(PluginToolResult.Content.Image)
        /// A `type` this version does not know, kept verbatim.
        case unknown(JSONValue)

        /// The `type` of this value.
        public var type: String {
            switch self {
            case .text: return "text"
            case .image: return "image"
            case .unknown(let value): return value["type"]?.stringValue ?? ""
            }
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: AnyCodingKey.self)
            let tag = try c.decode(String.self, forKey: AnyCodingKey("type"))
            if let known = try Content(tag: tag, c, decoder) {
                self = known
            } else {
                self = .unknown(try JSONValue(from: decoder))
            }
        }

        private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
            switch tag {
            case "text":
                let value = try c.decode(String.self, forKey: AnyCodingKey("text"))
                self = .text(value)
            case "image":
                self = .image(try PluginToolResult.Content.Image(from: decoder))
            default:
                return nil
            }
        }

        public func encode(to encoder: any Encoder) throws {
            switch self {
            case .text(let value):
                var c = encoder.container(keyedBy: AnyCodingKey.self)
                try c.encode("text", forKey: AnyCodingKey("type"))
                try c.encode(value, forKey: AnyCodingKey("text"))
            case .image(let value):
                try value.encode(to: encoder)
            case .unknown(let value):
                try value.encode(to: encoder)
            }
        }

        public struct Image: Codable, Hashable, Sendable {
            /// Base64.
            public var data: String
            public var mimeType: String

            public init(data: String, mimeType: String) {
                self.data = data
                self.mimeType = mimeType
            }

            private enum CodingKeys: String, CodingKey {
                case data
                case mimeType
                case _tag = "type"
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.data = try c.decode(String.self, forKey: .data)
                self.mimeType = try c.decode(String.self, forKey: .mimeType)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode("image", forKey: ._tag)
                try c.encode(self.data, forKey: .data)
                try c.encode(self.mimeType, forKey: .mimeType)
            }
        }
    }
}

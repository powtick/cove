// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum PluginSource: Codable, Hashable, Sendable {
    case library(PluginSource.Library)
    case package(PluginSource.Package)
    /// A `from` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `from` of this value.
    public var from: String {
        switch self {
        case .library: return "library"
        case .package: return "package"
        case .unknown(let value): return value["from"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("from"))
        if let known = try PluginSource(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "library":
            self = .library(try PluginSource.Library(from: decoder))
        case "package":
            self = .package(try PluginSource.Package(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .library(let value):
            try value.encode(to: encoder)
        case .package(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Library: Codable, Hashable, Sendable {
        public var library: String
        public var path: String

        public init(library: String, path: String) {
            self.library = library
            self.path = path
        }

        private enum CodingKeys: String, CodingKey {
            case library
            case path
            case _tag = "from"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.library = try c.decode(String.self, forKey: .library)
            self.path = try c.decode(String.self, forKey: .path)
            if self.library.utf16.count < 1 { throw schemaViolation("library must have at least 1 characters", at: c.codingPath + [CodingKeys.library]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("library", forKey: ._tag)
            try c.encode(self.library, forKey: .library)
            try c.encode(self.path, forKey: .path)
        }
    }

    public struct Package: Codable, Hashable, Sendable {
        /// The uploaded `.tar.gz`: its `ref`.
        public var package: String
        public var path: String

        public init(package: String, path: String) {
            self.package = package
            self.path = path
        }

        private enum CodingKeys: String, CodingKey {
            case package
            case path
            case _tag = "from"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.package = try c.decode(String.self, forKey: .package)
            self.path = try c.decode(String.self, forKey: .path)
            if self.package.utf16.count < 1 { throw schemaViolation("package must have at least 1 characters", at: c.codingPath + [CodingKeys.package]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("package", forKey: ._tag)
            try c.encode(self.package, forKey: .package)
            try c.encode(self.path, forKey: .path)
        }
    }
}

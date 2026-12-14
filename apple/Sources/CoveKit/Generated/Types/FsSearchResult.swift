// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsSearchResult: Codable, Hashable, Sendable {
    public var items: [FsSearchResult.ItemResult]

    public init(items: [FsSearchResult.ItemResult]) {
        self.items = items
    }

    private enum CodingKeys: String, CodingKey {
        case items
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([FsSearchResult.ItemResult].self, forKey: .items)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        /// Absolute path on the node.
        public var path: String
        /// What the path is. Open enum: unknown values must be accepted and kept. Values starting
        /// with `_` are reserved for extensions.
        public var kind: FsSearchResult.ItemResult.Kind

        public init(path: String, kind: FsSearchResult.ItemResult.Kind) {
            self.path = path
            self.kind = kind
        }

        private enum CodingKeys: String, CodingKey {
            case path
            case kind
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.path = try c.decode(String.self, forKey: .path)
            self.kind = try c.decode(FsSearchResult.ItemResult.Kind.self, forKey: .kind)
            if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.path, forKey: .path)
            try c.encode(self.kind, forKey: .kind)
        }

        /// What the path is. Open enum: unknown values must be accepted and kept. Values starting
        /// with `_` are reserved for extensions.
        public struct Kind: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
            public var rawValue: String

            public init(rawValue: String) {
                self.rawValue = rawValue
            }

            public init(stringLiteral value: String) {
                self.rawValue = value
            }

            public init(from decoder: any Decoder) throws {
                self.rawValue = try decoder.singleValueContainer().decode(String.self)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.singleValueContainer()
                try c.encode(rawValue)
            }

            public var description: String { rawValue }

            /// `file`
            public static let file = Kind(rawValue: "file")
            /// `dir`
            public static let dir = Kind(rawValue: "dir")

            /// The values this version knows.
            public static let knownValues: [Kind] = [.file, .dir]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }
}

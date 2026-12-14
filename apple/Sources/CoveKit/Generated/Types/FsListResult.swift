// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsListResult: Codable, Hashable, Sendable {
    public var items: [FsListResult.ItemResult]
    /// Opaque; absent on the last page.
    public var next: String?

    public init(items: [FsListResult.ItemResult], next: String? = nil) {
        self.items = items
        self.next = next
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([FsListResult.ItemResult].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        public var name: String
        /// Absolute path on the node.
        public var path: String
        /// What the entry is. Open enum: unknown values must be accepted and kept. Values starting
        /// with `_` are reserved for extensions.
        public var kind: FsListResult.ItemResult.Kind
        public var size: Int?
        /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
        public var mtime: Timestamp
        /// Git status of a path: added, modified, deleted, untracked. Open enum: unknown values
        /// must be accepted and kept. Values starting with `_` are reserved for extensions.
        public var git: FsListResult.ItemResult.Git?
        /// A directory with changed files inside.
        public var hasChanges: Bool?

        public init(
            name: String,
            path: String,
            kind: FsListResult.ItemResult.Kind,
            size: Int? = nil,
            mtime: Timestamp,
            git: FsListResult.ItemResult.Git? = nil,
            hasChanges: Bool? = nil
        ) {
            self.name = name
            self.path = path
            self.kind = kind
            self.size = size
            self.mtime = mtime
            self.git = git
            self.hasChanges = hasChanges
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case path
            case kind
            case size
            case mtime
            case git
            case hasChanges = "has_changes"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decode(String.self, forKey: .name)
            self.path = try c.decode(String.self, forKey: .path)
            self.kind = try c.decode(FsListResult.ItemResult.Kind.self, forKey: .kind)
            self.size = try c.decodeIfPresent(Int.self, forKey: .size)
            self.mtime = try c.decode(Timestamp.self, forKey: .mtime)
            self.git = try c.decodeIfPresent(FsListResult.ItemResult.Git.self, forKey: .git)
            self.hasChanges = try c.decodeIfPresent(Bool.self, forKey: .hasChanges)
            if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
            if let v = self.size {
                if v < 0 { throw schemaViolation("size must be at least 0", at: c.codingPath + [CodingKeys.size]) }
                if v > 9007199254740991 { throw schemaViolation("size must be at most 9007199254740991", at: c.codingPath + [CodingKeys.size]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.path, forKey: .path)
            try c.encode(self.kind, forKey: .kind)
            try c.encodeIfPresent(self.size, forKey: .size)
            try c.encode(self.mtime, forKey: .mtime)
            try c.encodeIfPresent(self.git, forKey: .git)
            try c.encodeIfPresent(self.hasChanges, forKey: .hasChanges)
        }

        /// What the entry is. Open enum: unknown values must be accepted and kept. Values starting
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
            /// `link`
            public static let link = Kind(rawValue: "link")

            /// The values this version knows.
            public static let knownValues: [Kind] = [.file, .dir, .link]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }

        /// Git status of a path: added, modified, deleted, untracked. Open enum: unknown values
        /// must be accepted and kept. Values starting with `_` are reserved for extensions.
        public struct Git: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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

            /// `A`
            public static let a = Git(rawValue: "A")
            /// `M`
            public static let m = Git(rawValue: "M")
            /// `D`
            public static let d = Git(rawValue: "D")
            /// `U`
            public static let u = Git(rawValue: "U")

            /// The values this version knows.
            public static let knownValues: [Git] = [.a, .m, .d, .u]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }
}

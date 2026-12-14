// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsGitStatusResult: Codable, Hashable, Sendable {
    public var items: [FsGitStatusResult.ItemResult]
    /// Opaque; absent on the last page.
    public var next: String?
    public var branch: String?

    public init(items: [FsGitStatusResult.ItemResult], next: String? = nil, branch: String? = nil) {
        self.items = items
        self.next = next
        self.branch = branch
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case branch
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([FsGitStatusResult.ItemResult].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
        try c.encodeIfPresent(self.branch, forKey: .branch)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        /// Absolute path on the node.
        public var path: String
        /// Git status of a path: added, modified, deleted, untracked. Open enum: unknown values
        /// must be accepted and kept. Values starting with `_` are reserved for extensions.
        public var status: FsGitStatusResult.ItemResult.Status

        public init(path: String, status: FsGitStatusResult.ItemResult.Status) {
            self.path = path
            self.status = status
        }

        private enum CodingKeys: String, CodingKey {
            case path
            case status
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.path = try c.decode(String.self, forKey: .path)
            self.status = try c.decode(FsGitStatusResult.ItemResult.Status.self, forKey: .status)
            if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.path, forKey: .path)
            try c.encode(self.status, forKey: .status)
        }

        /// Git status of a path: added, modified, deleted, untracked. Open enum: unknown values
        /// must be accepted and kept. Values starting with `_` are reserved for extensions.
        public struct Status: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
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
            public static let a = Status(rawValue: "A")
            /// `M`
            public static let m = Status(rawValue: "M")
            /// `D`
            public static let d = Status(rawValue: "D")
            /// `U`
            public static let u = Status(rawValue: "U")

            /// The values this version knows.
            public static let knownValues: [Status] = [.a, .m, .d, .u]

            /// Whether this version knows the value.
            public var isKnown: Bool { Self.knownValues.contains(self) }
        }
    }
}

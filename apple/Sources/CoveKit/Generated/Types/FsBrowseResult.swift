// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsBrowseResult: Codable, Hashable, Sendable {
    public var items: [FsBrowseResult.ItemResult]
    /// Opaque; absent on the last page.
    public var next: String?
    /// Absolute path on the node.
    public var path: String
    /// The registered workspace at this directory on the selected device.
    public var workspace: String?
    /// Available drive roots on the first home page of a Windows node.
    public var drives: [FsBrowseResult.Drive]?

    public init(
        items: [FsBrowseResult.ItemResult],
        next: String? = nil,
        path: String,
        workspace: String? = nil,
        drives: [FsBrowseResult.Drive]? = nil
    ) {
        self.items = items
        self.next = next
        self.path = path
        self.workspace = workspace
        self.drives = drives
    }

    private enum CodingKeys: String, CodingKey {
        case items
        case next
        case path
        case workspace
        case drives
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.items = try c.decode([FsBrowseResult.ItemResult].self, forKey: .items)
        self.next = try c.decodeIfPresent(String.self, forKey: .next)
        self.path = try c.decode(String.self, forKey: .path)
        self.workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
        self.drives = try c.decodeIfPresent([FsBrowseResult.Drive].self, forKey: .drives)
        if self.path.utf16.count < 1 { throw schemaViolation("path must have at least 1 characters", at: c.codingPath + [CodingKeys.path]) }
        if let v = self.workspace {
            if v.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.items, forKey: .items)
        try c.encodeIfPresent(self.next, forKey: .next)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.workspace, forKey: .workspace)
        try c.encodeIfPresent(self.drives, forKey: .drives)
    }

    public struct ItemResult: Codable, Hashable, Sendable {
        public var name: String
        public var isRepo: Bool
        /// The registered workspace at this directory on the selected device.
        public var workspace: String?

        public init(name: String, isRepo: Bool, workspace: String? = nil) {
            self.name = name
            self.isRepo = isRepo
            self.workspace = workspace
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case isRepo = "is_repo"
            case workspace
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decode(String.self, forKey: .name)
            self.isRepo = try c.decode(Bool.self, forKey: .isRepo)
            self.workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
            if let v = self.workspace {
                if v.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.name, forKey: .name)
            try c.encode(self.isRepo, forKey: .isRepo)
            try c.encodeIfPresent(self.workspace, forKey: .workspace)
        }
    }

    public struct Drive: Codable, Hashable, Sendable {
        /// Windows drive root.
        public var path: String
        /// The registered workspace at this directory on the selected device.
        public var workspace: String?

        public init(path: String, workspace: String? = nil) {
            self.path = path
            self.workspace = workspace
        }

        private enum CodingKeys: String, CodingKey {
            case path
            case workspace
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.path = try c.decode(String.self, forKey: .path)
            self.workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
            if let v = self.workspace {
                if v.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.path, forKey: .path)
            try c.encodeIfPresent(self.workspace, forKey: .workspace)
        }
    }
}

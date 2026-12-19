// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct FsGitDiffResult: Codable, Hashable, Sendable {
    public var hunks: [FsGitDiffResult.Hunk]
    /// All lines of this version are new. Reuse the matching file read instead of downloading a
    /// second copy.
    public var untrackedVersion: String?

    public init(hunks: [FsGitDiffResult.Hunk], untrackedVersion: String? = nil) {
        self.hunks = hunks
        self.untrackedVersion = untrackedVersion
    }

    private enum CodingKeys: String, CodingKey {
        case hunks
        case untrackedVersion = "untracked_version"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.hunks = try c.decode([FsGitDiffResult.Hunk].self, forKey: .hunks)
        self.untrackedVersion = try c.decodeIfPresent(String.self, forKey: .untrackedVersion)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.hunks, forKey: .hunks)
        try c.encodeIfPresent(self.untrackedVersion, forKey: .untrackedVersion)
    }

    public struct Hunk: Codable, Hashable, Sendable {
        public var oldStart: Int
        public var oldLines: Int
        public var newStart: Int
        public var newLines: Int
        public var lines: [String]

        public init(oldStart: Int, oldLines: Int, newStart: Int, newLines: Int, lines: [String]) {
            self.oldStart = oldStart
            self.oldLines = oldLines
            self.newStart = newStart
            self.newLines = newLines
            self.lines = lines
        }

        private enum CodingKeys: String, CodingKey {
            case oldStart = "old_start"
            case oldLines = "old_lines"
            case newStart = "new_start"
            case newLines = "new_lines"
            case lines
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.oldStart = try c.decode(Int.self, forKey: .oldStart)
            self.oldLines = try c.decode(Int.self, forKey: .oldLines)
            self.newStart = try c.decode(Int.self, forKey: .newStart)
            self.newLines = try c.decode(Int.self, forKey: .newLines)
            self.lines = try c.decode([String].self, forKey: .lines)
            if self.oldStart < 0 { throw schemaViolation("old_start must be at least 0", at: c.codingPath + [CodingKeys.oldStart]) }
            if self.oldStart > 9007199254740991 { throw schemaViolation("old_start must be at most 9007199254740991", at: c.codingPath + [CodingKeys.oldStart]) }
            if self.oldLines < 0 { throw schemaViolation("old_lines must be at least 0", at: c.codingPath + [CodingKeys.oldLines]) }
            if self.oldLines > 9007199254740991 { throw schemaViolation("old_lines must be at most 9007199254740991", at: c.codingPath + [CodingKeys.oldLines]) }
            if self.newStart < 0 { throw schemaViolation("new_start must be at least 0", at: c.codingPath + [CodingKeys.newStart]) }
            if self.newStart > 9007199254740991 { throw schemaViolation("new_start must be at most 9007199254740991", at: c.codingPath + [CodingKeys.newStart]) }
            if self.newLines < 0 { throw schemaViolation("new_lines must be at least 0", at: c.codingPath + [CodingKeys.newLines]) }
            if self.newLines > 9007199254740991 { throw schemaViolation("new_lines must be at most 9007199254740991", at: c.codingPath + [CodingKeys.newLines]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.oldStart, forKey: .oldStart)
            try c.encode(self.oldLines, forKey: .oldLines)
            try c.encode(self.newStart, forKey: .newStart)
            try c.encode(self.newLines, forKey: .newLines)
            try c.encode(self.lines, forKey: .lines)
        }
    }
}

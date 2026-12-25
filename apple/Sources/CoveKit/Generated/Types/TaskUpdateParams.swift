// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TaskUpdateParams: Codable, Hashable, Sendable {
    public var task: String
    public var changes: TaskUpdateParams.Changes
    /// The object's version as last read; a different one gets `conflict`.
    public var version: Int

    public init(task: String, changes: TaskUpdateParams.Changes, version: Int) {
        self.task = task
        self.changes = changes
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case task
        case changes
        case version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.task = try c.decode(String.self, forKey: .task)
        self.changes = try c.decode(TaskUpdateParams.Changes.self, forKey: .changes)
        self.version = try c.decode(Int.self, forKey: .version)
        if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
        if self.version < 1 { throw schemaViolation("version must be at least 1", at: c.codingPath + [CodingKeys.version]) }
        if self.version > 9007199254740991 { throw schemaViolation("version must be at most 9007199254740991", at: c.codingPath + [CodingKeys.version]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.task, forKey: .task)
        try c.encode(self.changes, forKey: .changes)
        try c.encode(self.version, forKey: .version)
    }

    public struct Changes: Codable, Hashable, Sendable {
        public var name: String?
        public var triggers: TaskTriggers?
        public var action: TaskAction?

        public init(name: String? = nil, triggers: TaskTriggers? = nil, action: TaskAction? = nil) {
            self.name = name
            self.triggers = triggers
            self.action = action
        }

        private enum CodingKeys: String, CodingKey {
            case name
            case triggers
            case action
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.name = try c.decodeIfPresent(String.self, forKey: .name)
            self.triggers = try c.decodeIfPresent(TaskTriggers.self, forKey: .triggers)
            self.action = try c.decodeIfPresent(TaskAction.self, forKey: .action)
            if let v = self.name {
                if v.utf16.count < 1 { throw schemaViolation("name must have at least 1 characters", at: c.codingPath + [CodingKeys.name]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(self.name, forKey: .name)
            try c.encodeIfPresent(self.triggers, forKey: .triggers)
            try c.encodeIfPresent(self.action, forKey: .action)
        }
    }
}

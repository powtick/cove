// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Who did it (`Actor` in the docs).
public enum CoveActor: Codable, Hashable, Sendable {
    /// A person: an app on a device, or the command line in a terminal outside Cove.
    case device(CoveActor.DeviceActor)
    /// An agent in another session (M3).
    case agent(session: String)
    /// A scheduled task.
    case task(CoveActor.Task)
    /// An extension (not in the MVP; the type stays).
    case `extension`(String)
    /// The hub itself (for example the resume after a service switch).
    case system
    /// A `kind` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .device: return "device"
        case .agent: return "agent"
        case .task: return "task"
        case .extension: return "extension"
        case .system: return "system"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        if let known = try CoveActor(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "device":
            self = .device(try CoveActor.DeviceActor(from: decoder))
        case "agent":
            let value = try c.decode(String.self, forKey: AnyCodingKey("session"))
            if value.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [AnyCodingKey("session")]) }
            self = .agent(session: value)
        case "task":
            self = .task(try CoveActor.Task(from: decoder))
        case "extension":
            let value = try c.decode(String.self, forKey: AnyCodingKey("extension"))
            if value.utf16.count < 1 { throw schemaViolation("extension must have at least 1 characters", at: c.codingPath + [AnyCodingKey("extension")]) }
            self = .extension(value)
        case "system":
            self = .system
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .device(let value):
            try value.encode(to: encoder)
        case .agent(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("agent", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("session"))
        case .task(let value):
            try value.encode(to: encoder)
        case .extension(let value):
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("extension", forKey: AnyCodingKey("kind"))
            try c.encode(value, forKey: AnyCodingKey("extension"))
        case .system:
            var c = encoder.container(keyedBy: AnyCodingKey.self)
            try c.encode("system", forKey: AnyCodingKey("kind"))
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    /// A person: an app on a device, or the command line in a terminal outside Cove.
    public struct DeviceActor: Codable, Hashable, Sendable {
        public var device: String
        public var client: String?

        public init(device: String, client: String? = nil) {
            self.device = device
            self.client = client
        }

        private enum CodingKeys: String, CodingKey {
            case device
            case client
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.device = try c.decode(String.self, forKey: .device)
            self.client = try c.decodeIfPresent(String.self, forKey: .client)
            if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
            if let v = self.client {
                if v.utf16.count < 1 { throw schemaViolation("client must have at least 1 characters", at: c.codingPath + [CodingKeys.client]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("device", forKey: ._tag)
            try c.encode(self.device, forKey: .device)
            try c.encodeIfPresent(self.client, forKey: .client)
        }
    }

    /// A scheduled task.
    public struct Task: Codable, Hashable, Sendable {
        public var task: String
        public var run: String

        public init(task: String, run: String) {
            self.task = task
            self.run = run
        }

        private enum CodingKeys: String, CodingKey {
            case task
            case run
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.task = try c.decode(String.self, forKey: .task)
            self.run = try c.decode(String.self, forKey: .run)
            if self.task.utf16.count < 1 { throw schemaViolation("task must have at least 1 characters", at: c.codingPath + [CodingKeys.task]) }
            if self.run.utf16.count < 1 { throw schemaViolation("run must have at least 1 characters", at: c.codingPath + [CodingKeys.run]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("task", forKey: ._tag)
            try c.encode(self.task, forKey: .task)
            try c.encode(self.run, forKey: .run)
        }
    }
}

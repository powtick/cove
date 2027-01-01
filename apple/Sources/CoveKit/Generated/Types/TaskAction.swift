// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// What a task does: open a session, or send to one.
public enum TaskAction: Codable, Hashable, Sendable {
    case create(TaskAction.Create)
    case send(TaskAction.Send)
    /// A `kind` this version does not know, kept verbatim.
    case unknown(JSONValue)

    /// The `kind` of this value.
    public var kind: String {
        switch self {
        case .create: return "create"
        case .send: return "send"
        case .unknown(let value): return value["kind"]?.stringValue ?? ""
        }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        let tag = try c.decode(String.self, forKey: AnyCodingKey("kind"))
        if let known = try TaskAction(tag: tag, c, decoder) {
            self = known
        } else {
            self = .unknown(try JSONValue(from: decoder))
        }
    }

    private init?(tag: String, _ c: KeyedDecodingContainer<AnyCodingKey>, _ decoder: any Decoder) throws {
        switch tag {
        case "create":
            self = .create(try TaskAction.Create(from: decoder))
        case "send":
            self = .send(try TaskAction.Send(from: decoder))
        default:
            return nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .create(let value):
            try value.encode(to: encoder)
        case .send(let value):
            try value.encode(to: encoder)
        case .unknown(let value):
            try value.encode(to: encoder)
        }
    }

    public struct Create: Codable, Hashable, Sendable {
        public var device: String
        public var agent: String
        public var form: TaskAction.Create.Form?
        public var workspace: String
        public var worktree: String?
        public var newWorktree: Bool
        public var subdir: String?
        /// Absent: the agent's own subscription.
        public var service: String?
        /// Launch settings with the native model ID and optional effort.
        public var config: [String: String]
        public var prompt: String
        public var attachments: [TaskAction.Create.AttachmentCreate]

        public init(
            device: String,
            agent: String,
            form: TaskAction.Create.Form? = nil,
            workspace: String,
            worktree: String? = nil,
            newWorktree: Bool,
            subdir: String? = nil,
            service: String? = nil,
            config: [String: String],
            prompt: String,
            attachments: [TaskAction.Create.AttachmentCreate]
        ) {
            self.device = device
            self.agent = agent
            self.form = form
            self.workspace = workspace
            self.worktree = worktree
            self.newWorktree = newWorktree
            self.subdir = subdir
            self.service = service
            self.config = config
            self.prompt = prompt
            self.attachments = attachments
        }

        private enum CodingKeys: String, CodingKey {
            case device
            case agent
            case form
            case workspace
            case worktree
            case newWorktree = "new_worktree"
            case subdir
            case service
            case config
            case prompt
            case attachments
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.device = try c.decode(String.self, forKey: .device)
            self.agent = try c.decode(String.self, forKey: .agent)
            self.form = try c.decodeIfPresent(TaskAction.Create.Form.self, forKey: .form)
            self.workspace = try c.decode(String.self, forKey: .workspace)
            self.worktree = try c.decodeIfPresent(String.self, forKey: .worktree)
            self.newWorktree = try c.decode(Bool.self, forKey: .newWorktree)
            self.subdir = try c.decodeIfPresent(String.self, forKey: .subdir)
            self.service = try c.decodeIfPresent(String.self, forKey: .service)
            self.config = try c.decode([String: String].self, forKey: .config)
            self.prompt = try c.decode(String.self, forKey: .prompt)
            self.attachments = try c.decode([TaskAction.Create.AttachmentCreate].self, forKey: .attachments)
            if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
            if self.workspace.utf16.count < 1 { throw schemaViolation("workspace must have at least 1 characters", at: c.codingPath + [CodingKeys.workspace]) }
            if let v = self.worktree {
                if v.utf16.count < 1 { throw schemaViolation("worktree must have at least 1 characters", at: c.codingPath + [CodingKeys.worktree]) }
            }
            if let v = self.service {
                if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("create", forKey: ._tag)
            try c.encode(self.device, forKey: .device)
            try c.encode(self.agent, forKey: .agent)
            try c.encodeIfPresent(self.form, forKey: .form)
            try c.encode(self.workspace, forKey: .workspace)
            try c.encodeIfPresent(self.worktree, forKey: .worktree)
            try c.encode(self.newWorktree, forKey: .newWorktree)
            try c.encodeIfPresent(self.subdir, forKey: .subdir)
            try c.encodeIfPresent(self.service, forKey: .service)
            try c.encode(self.config, forKey: .config)
            try c.encode(self.prompt, forKey: .prompt)
            try c.encode(self.attachments, forKey: .attachments)
        }

        public enum Form: String, Codable, Hashable, Sendable, CaseIterable {
            case terminal
        }

        public struct AttachmentCreate: Codable, Hashable, Sendable {
            public var ref: String
            public var `as`: TaskAction.Create.AttachmentCreate.As
            /// The file's name; the hub fills it in.
            public var name: String?

            public init(ref: String, `as`: TaskAction.Create.AttachmentCreate.As, name: String? = nil) {
                self.ref = ref
                self.as = `as`
                self.name = name
            }

            private enum CodingKeys: String, CodingKey {
                case ref
                case `as`
                case name
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.ref = try c.decode(String.self, forKey: .ref)
                self.as = try c.decode(TaskAction.Create.AttachmentCreate.As.self, forKey: .as)
                self.name = try c.decodeIfPresent(String.self, forKey: .name)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.ref, forKey: .ref)
                try c.encode(self.as, forKey: .as)
                try c.encodeIfPresent(self.name, forKey: .name)
            }

            public enum As: String, Codable, Hashable, Sendable, CaseIterable {
                case image
                case attachment
            }
        }
    }

    public struct Send: Codable, Hashable, Sendable {
        public var session: String
        /// Resolve its current main session at launch.
        public var topic: String?
        public var prompt: String
        public var attachments: [TaskAction.Send.AttachmentSend]

        public init(
            session: String,
            topic: String? = nil,
            prompt: String,
            attachments: [TaskAction.Send.AttachmentSend]
        ) {
            self.session = session
            self.topic = topic
            self.prompt = prompt
            self.attachments = attachments
        }

        private enum CodingKeys: String, CodingKey {
            case session
            case topic
            case prompt
            case attachments
            case _tag = "kind"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.session = try c.decode(String.self, forKey: .session)
            self.topic = try c.decodeIfPresent(String.self, forKey: .topic)
            self.prompt = try c.decode(String.self, forKey: .prompt)
            self.attachments = try c.decode([TaskAction.Send.AttachmentSend].self, forKey: .attachments)
            if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
            if let v = self.topic {
                if v.utf16.count < 1 { throw schemaViolation("topic must have at least 1 characters", at: c.codingPath + [CodingKeys.topic]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode("send", forKey: ._tag)
            try c.encode(self.session, forKey: .session)
            try c.encodeIfPresent(self.topic, forKey: .topic)
            try c.encode(self.prompt, forKey: .prompt)
            try c.encode(self.attachments, forKey: .attachments)
        }

        public struct AttachmentSend: Codable, Hashable, Sendable {
            public var ref: String
            public var `as`: TaskAction.Send.AttachmentSend.As
            /// The file's name; the hub fills it in.
            public var name: String?

            public init(ref: String, `as`: TaskAction.Send.AttachmentSend.As, name: String? = nil) {
                self.ref = ref
                self.as = `as`
                self.name = name
            }

            private enum CodingKeys: String, CodingKey {
                case ref
                case `as`
                case name
            }

            public init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.ref = try c.decode(String.self, forKey: .ref)
                self.as = try c.decode(TaskAction.Send.AttachmentSend.As.self, forKey: .as)
                self.name = try c.decodeIfPresent(String.self, forKey: .name)
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.ref, forKey: .ref)
                try c.encode(self.as, forKey: .as)
                try c.encodeIfPresent(self.name, forKey: .name)
            }

            public enum As: String, Codable, Hashable, Sendable, CaseIterable {
                case image
                case attachment
            }
        }
    }
}

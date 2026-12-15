// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// `data` of a Cove error. Unknown names are handled by their code's class.
public struct CoveErrorData: Codable, Hashable, Sendable {
    /// Stable snake_case name. Open: treat an unknown name by its code's class.
    public var name: String
    /// Sending the same request again may succeed. Default false.
    public var retryable: Bool?
    /// More detail for people; not stable.
    public var message: String?
    /// For `capability_missing`: the capability.
    public var capability: String?
    /// For `forbidden`: the method category the product refused (`METHOD_CATEGORIES`).
    public var category: String?
    /// For `unsupported_version`: versions the bridge speaks.
    public var supported: [String]?
    /// `conflict`: the object as it is now.
    public var current: JSONValue?
    public var agent: String?
    public var device: String?
    public var module: HubModule?
    /// `unsupported_version`: the `_cove` API versions the hub speaks.
    public var api: [Int]?
    /// The version now available.
    public var available: String?
    public var branch: String?
    /// `file_changed`: the file's version now.
    public var currentVersion: String?
    /// The setting, secret or field that was refused.
    public var field: String?
    public var files: Int?
    public var maxBytes: Int?
    public var minLength: Int?
    public var minVersion: String?
    public var offset: Int?
    public var reason: String?
    /// Why the agent cannot start (`not_installed`, `auth_required`, …).
    public var reasons: [String]?
    public var requestID: String?
    public var retryAfterS: Int?
    public var service: String?
    public var session: String?
    public var sessions: Int?
    public var worktree: Worktree?

    public init(
        name: String,
        retryable: Bool? = nil,
        message: String? = nil,
        capability: String? = nil,
        category: String? = nil,
        supported: [String]? = nil,
        current: JSONValue? = nil,
        agent: String? = nil,
        device: String? = nil,
        module: HubModule? = nil,
        api: [Int]? = nil,
        available: String? = nil,
        branch: String? = nil,
        currentVersion: String? = nil,
        field: String? = nil,
        files: Int? = nil,
        maxBytes: Int? = nil,
        minLength: Int? = nil,
        minVersion: String? = nil,
        offset: Int? = nil,
        reason: String? = nil,
        reasons: [String]? = nil,
        requestID: String? = nil,
        retryAfterS: Int? = nil,
        service: String? = nil,
        session: String? = nil,
        sessions: Int? = nil,
        worktree: Worktree? = nil
    ) {
        self.name = name
        self.retryable = retryable
        self.message = message
        self.capability = capability
        self.category = category
        self.supported = supported
        self.current = current
        self.agent = agent
        self.device = device
        self.module = module
        self.api = api
        self.available = available
        self.branch = branch
        self.currentVersion = currentVersion
        self.field = field
        self.files = files
        self.maxBytes = maxBytes
        self.minLength = minLength
        self.minVersion = minVersion
        self.offset = offset
        self.reason = reason
        self.reasons = reasons
        self.requestID = requestID
        self.retryAfterS = retryAfterS
        self.service = service
        self.session = session
        self.sessions = sessions
        self.worktree = worktree
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case retryable
        case message
        case capability
        case category
        case supported
        case current
        case agent
        case device
        case module
        case api
        case available
        case branch
        case currentVersion = "current_version"
        case field
        case files
        case maxBytes = "max_bytes"
        case minLength = "min_length"
        case minVersion = "min_version"
        case offset
        case reason
        case reasons
        case requestID = "request_id"
        case retryAfterS = "retry_after_s"
        case service
        case session
        case sessions
        case worktree
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.retryable = try c.decodeIfPresent(Bool.self, forKey: .retryable)
        self.message = try c.decodeIfPresent(String.self, forKey: .message)
        self.capability = try c.decodeIfPresent(String.self, forKey: .capability)
        self.category = try c.decodeIfPresent(String.self, forKey: .category)
        self.supported = try c.decodeIfPresent([String].self, forKey: .supported)
        self.current = try c.decodeJSONIfPresent(forKey: .current)
        self.agent = try c.decodeIfPresent(String.self, forKey: .agent)
        self.device = try c.decodeIfPresent(String.self, forKey: .device)
        self.module = try c.decodeIfPresent(HubModule.self, forKey: .module)
        self.api = try c.decodeIfPresent([Int].self, forKey: .api)
        self.available = try c.decodeIfPresent(String.self, forKey: .available)
        self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
        self.currentVersion = try c.decodeIfPresent(String.self, forKey: .currentVersion)
        self.field = try c.decodeIfPresent(String.self, forKey: .field)
        self.files = try c.decodeIfPresent(Int.self, forKey: .files)
        self.maxBytes = try c.decodeIfPresent(Int.self, forKey: .maxBytes)
        self.minLength = try c.decodeIfPresent(Int.self, forKey: .minLength)
        self.minVersion = try c.decodeIfPresent(String.self, forKey: .minVersion)
        self.offset = try c.decodeIfPresent(Int.self, forKey: .offset)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.reasons = try c.decodeIfPresent([String].self, forKey: .reasons)
        self.requestID = try c.decodeIfPresent(String.self, forKey: .requestID)
        self.retryAfterS = try c.decodeIfPresent(Int.self, forKey: .retryAfterS)
        self.service = try c.decodeIfPresent(String.self, forKey: .service)
        self.session = try c.decodeIfPresent(String.self, forKey: .session)
        self.sessions = try c.decodeIfPresent(Int.self, forKey: .sessions)
        self.worktree = try c.decodeIfPresent(Worktree.self, forKey: .worktree)
        if let v = self.api {
            for e0 in v {
                if e0 < -9007199254740991 { throw schemaViolation("api elements must be at least -9007199254740991", at: c.codingPath + [CodingKeys.api]) }
                if e0 > 9007199254740991 { throw schemaViolation("api elements must be at most 9007199254740991", at: c.codingPath + [CodingKeys.api]) }
            }
        }
        if let v = self.files {
            if v < 0 { throw schemaViolation("files must be at least 0", at: c.codingPath + [CodingKeys.files]) }
            if v > 9007199254740991 { throw schemaViolation("files must be at most 9007199254740991", at: c.codingPath + [CodingKeys.files]) }
        }
        if let v = self.maxBytes {
            if v < 0 { throw schemaViolation("max_bytes must be at least 0", at: c.codingPath + [CodingKeys.maxBytes]) }
            if v > 9007199254740991 { throw schemaViolation("max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.maxBytes]) }
        }
        if let v = self.minLength {
            if v < 0 { throw schemaViolation("min_length must be at least 0", at: c.codingPath + [CodingKeys.minLength]) }
            if v > 9007199254740991 { throw schemaViolation("min_length must be at most 9007199254740991", at: c.codingPath + [CodingKeys.minLength]) }
        }
        if let v = self.offset {
            if v < 0 { throw schemaViolation("offset must be at least 0", at: c.codingPath + [CodingKeys.offset]) }
            if v > 9007199254740991 { throw schemaViolation("offset must be at most 9007199254740991", at: c.codingPath + [CodingKeys.offset]) }
        }
        if let v = self.retryAfterS {
            if v < 0 { throw schemaViolation("retry_after_s must be at least 0", at: c.codingPath + [CodingKeys.retryAfterS]) }
            if v > 9007199254740991 { throw schemaViolation("retry_after_s must be at most 9007199254740991", at: c.codingPath + [CodingKeys.retryAfterS]) }
        }
        if let v = self.sessions {
            if v < 0 { throw schemaViolation("sessions must be at least 0", at: c.codingPath + [CodingKeys.sessions]) }
            if v > 9007199254740991 { throw schemaViolation("sessions must be at most 9007199254740991", at: c.codingPath + [CodingKeys.sessions]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encodeIfPresent(self.retryable, forKey: .retryable)
        try c.encodeIfPresent(self.message, forKey: .message)
        try c.encodeIfPresent(self.capability, forKey: .capability)
        try c.encodeIfPresent(self.category, forKey: .category)
        try c.encodeIfPresent(self.supported, forKey: .supported)
        try c.encodeIfPresent(self.current, forKey: .current)
        try c.encodeIfPresent(self.agent, forKey: .agent)
        try c.encodeIfPresent(self.device, forKey: .device)
        try c.encodeIfPresent(self.module, forKey: .module)
        try c.encodeIfPresent(self.api, forKey: .api)
        try c.encodeIfPresent(self.available, forKey: .available)
        try c.encodeIfPresent(self.branch, forKey: .branch)
        try c.encodeIfPresent(self.currentVersion, forKey: .currentVersion)
        try c.encodeIfPresent(self.field, forKey: .field)
        try c.encodeIfPresent(self.files, forKey: .files)
        try c.encodeIfPresent(self.maxBytes, forKey: .maxBytes)
        try c.encodeIfPresent(self.minLength, forKey: .minLength)
        try c.encodeIfPresent(self.minVersion, forKey: .minVersion)
        try c.encodeIfPresent(self.offset, forKey: .offset)
        try c.encodeIfPresent(self.reason, forKey: .reason)
        try c.encodeIfPresent(self.reasons, forKey: .reasons)
        try c.encodeIfPresent(self.requestID, forKey: .requestID)
        try c.encodeIfPresent(self.retryAfterS, forKey: .retryAfterS)
        try c.encodeIfPresent(self.service, forKey: .service)
        try c.encodeIfPresent(self.session, forKey: .session)
        try c.encodeIfPresent(self.sessions, forKey: .sessions)
        try c.encodeIfPresent(self.worktree, forKey: .worktree)
    }
}

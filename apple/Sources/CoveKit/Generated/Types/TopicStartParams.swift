// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct TopicStartParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var device: String
    /// A name unique among active sessions in the domain.
    public var name: String?
    /// Display title set at creation. Agent titles cannot replace it.
    public var title: String?
    /// ABP agent id.
    public var agent: String
    public var form: TopicStartParams.Form?
    public var place: Place?
    /// Working directory relative to the workspace.
    public var subdir: String?
    /// Launch settings by ABP `bridge.lifecycle@1` parameter name (model, permission mode, …).
    public var config: [String: String]?
    public var service: String?
    public var firstInput: FirstInput?
    public var topicName: TopicName
    public var repos: [TopicRepoInput]?

    public init(
        requestID: String,
        device: String,
        name: String? = nil,
        title: String? = nil,
        agent: String,
        form: TopicStartParams.Form? = nil,
        place: Place? = nil,
        subdir: String? = nil,
        config: [String: String]? = nil,
        service: String? = nil,
        firstInput: FirstInput? = nil,
        topicName: TopicName,
        repos: [TopicRepoInput]? = nil
    ) {
        self.requestID = requestID
        self.device = device
        self.name = name
        self.title = title
        self.agent = agent
        self.form = form
        self.place = place
        self.subdir = subdir
        self.config = config
        self.service = service
        self.firstInput = firstInput
        self.topicName = topicName
        self.repos = repos
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case device
        case name
        case title
        case agent
        case form
        case place
        case subdir
        case config
        case service
        case firstInput = "first_input"
        case topicName = "topic_name"
        case repos
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.device = try c.decode(String.self, forKey: .device)
        self.name = try c.decodeIfPresent(String.self, forKey: .name)
        self.title = try c.decodeIfPresent(String.self, forKey: .title)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.form = try c.decodeIfPresent(TopicStartParams.Form.self, forKey: .form)
        self.place = try c.decodeIfPresent(Place.self, forKey: .place)
        self.subdir = try c.decodeIfPresent(String.self, forKey: .subdir)
        self.config = try c.decodeIfPresent([String: String].self, forKey: .config)
        self.service = try c.decodeIfPresent(String.self, forKey: .service)
        self.firstInput = try c.decodeIfPresent(FirstInput.self, forKey: .firstInput)
        self.topicName = try c.decode(TopicName.self, forKey: .topicName)
        self.repos = try c.decodeIfPresent([TopicRepoInput].self, forKey: .repos)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.device.utf16.count < 1 { throw schemaViolation("device must have at least 1 characters", at: c.codingPath + [CodingKeys.device]) }
        if let v = self.title {
            if v.utf16.count < 1 { throw schemaViolation("title must have at least 1 characters", at: c.codingPath + [CodingKeys.title]) }
        }
        if let v = self.service {
            if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
        }
        if let v = self.repos {
            if v.count > 200 { throw schemaViolation("repos must have at most 200 elements", at: c.codingPath + [CodingKeys.repos]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.device, forKey: .device)
        try c.encodeIfPresent(self.name, forKey: .name)
        try c.encodeIfPresent(self.title, forKey: .title)
        try c.encode(self.agent, forKey: .agent)
        try c.encodeIfPresent(self.form, forKey: .form)
        try c.encodeIfPresent(self.place, forKey: .place)
        try c.encodeIfPresent(self.subdir, forKey: .subdir)
        try c.encodeIfPresent(self.config, forKey: .config)
        try c.encodeIfPresent(self.service, forKey: .service)
        try c.encodeIfPresent(self.firstInput, forKey: .firstInput)
        try c.encode(self.topicName, forKey: .topicName)
        try c.encodeIfPresent(self.repos, forKey: .repos)
    }

    public enum Form: String, Codable, Hashable, Sendable, CaseIterable {
        case terminal
    }
}

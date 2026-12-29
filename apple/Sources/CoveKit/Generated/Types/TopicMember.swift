// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// A session of a topic, in brief.
public struct TopicMember: Codable, Hashable, Sendable {
    public var id: String
    /// The name it is addressed by.
    public var name: String?
    public var title: String?
    public var main: Bool
    /// The session of this topic that sent it out. Absent at the outermost level.
    public var parent: String?
    public var status: TopicMember.Status
    /// ABP agent id.
    public var agent: String
    /// The device's name.
    public var device: String
    /// The repository's or directory's name.
    public var repo: String?
    public var branch: String?

    public init(
        id: String,
        name: String? = nil,
        title: String? = nil,
        main: Bool,
        parent: String? = nil,
        status: TopicMember.Status,
        agent: String,
        device: String,
        repo: String? = nil,
        branch: String? = nil
    ) {
        self.id = id
        self.name = name
        self.title = title
        self.main = main
        self.parent = parent
        self.status = status
        self.agent = agent
        self.device = device
        self.repo = repo
        self.branch = branch
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case name
        case title
        case main
        case parent
        case status
        case agent
        case device
        case repo
        case branch
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.name = try c.decodeIfPresent(String.self, forKey: .name)
        self.title = try c.decodeIfPresent(String.self, forKey: .title)
        self.main = try c.decode(Bool.self, forKey: .main)
        self.parent = try c.decodeIfPresent(String.self, forKey: .parent)
        self.status = try c.decode(TopicMember.Status.self, forKey: .status)
        self.agent = try c.decode(String.self, forKey: .agent)
        self.device = try c.decode(String.self, forKey: .device)
        self.repo = try c.decodeIfPresent(String.self, forKey: .repo)
        self.branch = try c.decodeIfPresent(String.self, forKey: .branch)
        if self.id.utf16.count < 1 { throw schemaViolation("id must have at least 1 characters", at: c.codingPath + [CodingKeys.id]) }
        if let v = self.parent {
            if v.utf16.count < 1 { throw schemaViolation("parent must have at least 1 characters", at: c.codingPath + [CodingKeys.parent]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.id, forKey: .id)
        try c.encodeIfPresent(self.name, forKey: .name)
        try c.encodeIfPresent(self.title, forKey: .title)
        try c.encode(self.main, forKey: .main)
        try c.encodeIfPresent(self.parent, forKey: .parent)
        try c.encode(self.status, forKey: .status)
        try c.encode(self.agent, forKey: .agent)
        try c.encode(self.device, forKey: .device)
        try c.encodeIfPresent(self.repo, forKey: .repo)
        try c.encodeIfPresent(self.branch, forKey: .branch)
    }

    public enum Status: String, Codable, Hashable, Sendable, CaseIterable {
        case working
        case waiting
        case failed
        case idle
        case closed
    }
}

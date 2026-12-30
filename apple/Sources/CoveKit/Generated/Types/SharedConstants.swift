// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Thresholds and limits clients need.
public struct SharedConstants: Codable, Hashable, Sendable {
    public var resourceWarnPercent: Int
    public var resourceCriticalPercent: Int
    public var attachmentMaxBytes: Int
    public var maxAttachmentsPerMessage: Int
    public var photoMaxLongEdgePx: Int
    public var pageDefaultLimit: Int
    public var pageMaxLimit: Int
    public var itemContentMaxBytes: Int?
    public var fsEditMaxBytes: Int
    public var fsChunkBytes: Int?
    public var fsSearchDefaultLimit: Int?
    public var notifyHeartbeatMs: Int?
    public var presenceReportIntervalMs: Int?
    public var pushEscalateMs: Int?
    /// Maximum projects per topic. Presence indicates support for topic homes and project lists.
    public var topicReposMax: Int?
    /// Maximum UTF-16 code units in a trimmed topic project note.
    public var topicRepoNoteMaxChars: Int?
    /// The largest domain logo. A hub without `domain/set_logo` leaves it out.
    public var domainLogoMaxBytes: Int?

    public init(
        resourceWarnPercent: Int,
        resourceCriticalPercent: Int,
        attachmentMaxBytes: Int,
        maxAttachmentsPerMessage: Int,
        photoMaxLongEdgePx: Int,
        pageDefaultLimit: Int,
        pageMaxLimit: Int,
        itemContentMaxBytes: Int? = nil,
        fsEditMaxBytes: Int,
        fsChunkBytes: Int? = nil,
        fsSearchDefaultLimit: Int? = nil,
        notifyHeartbeatMs: Int? = nil,
        presenceReportIntervalMs: Int? = nil,
        pushEscalateMs: Int? = nil,
        topicReposMax: Int? = nil,
        topicRepoNoteMaxChars: Int? = nil,
        domainLogoMaxBytes: Int? = nil
    ) {
        self.resourceWarnPercent = resourceWarnPercent
        self.resourceCriticalPercent = resourceCriticalPercent
        self.attachmentMaxBytes = attachmentMaxBytes
        self.maxAttachmentsPerMessage = maxAttachmentsPerMessage
        self.photoMaxLongEdgePx = photoMaxLongEdgePx
        self.pageDefaultLimit = pageDefaultLimit
        self.pageMaxLimit = pageMaxLimit
        self.itemContentMaxBytes = itemContentMaxBytes
        self.fsEditMaxBytes = fsEditMaxBytes
        self.fsChunkBytes = fsChunkBytes
        self.fsSearchDefaultLimit = fsSearchDefaultLimit
        self.notifyHeartbeatMs = notifyHeartbeatMs
        self.presenceReportIntervalMs = presenceReportIntervalMs
        self.pushEscalateMs = pushEscalateMs
        self.topicReposMax = topicReposMax
        self.topicRepoNoteMaxChars = topicRepoNoteMaxChars
        self.domainLogoMaxBytes = domainLogoMaxBytes
    }

    private enum CodingKeys: String, CodingKey {
        case resourceWarnPercent = "resource_warn_percent"
        case resourceCriticalPercent = "resource_critical_percent"
        case attachmentMaxBytes = "attachment_max_bytes"
        case maxAttachmentsPerMessage = "max_attachments_per_message"
        case photoMaxLongEdgePx = "photo_max_long_edge_px"
        case pageDefaultLimit = "page_default_limit"
        case pageMaxLimit = "page_max_limit"
        case itemContentMaxBytes = "item_content_max_bytes"
        case fsEditMaxBytes = "fs_edit_max_bytes"
        case fsChunkBytes = "fs_chunk_bytes"
        case fsSearchDefaultLimit = "fs_search_default_limit"
        case notifyHeartbeatMs = "notify_heartbeat_ms"
        case presenceReportIntervalMs = "presence_report_interval_ms"
        case pushEscalateMs = "push_escalate_ms"
        case topicReposMax = "topic_repos_max"
        case topicRepoNoteMaxChars = "topic_repo_note_max_chars"
        case domainLogoMaxBytes = "domain_logo_max_bytes"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.resourceWarnPercent = try c.decode(Int.self, forKey: .resourceWarnPercent)
        self.resourceCriticalPercent = try c.decode(Int.self, forKey: .resourceCriticalPercent)
        self.attachmentMaxBytes = try c.decode(Int.self, forKey: .attachmentMaxBytes)
        self.maxAttachmentsPerMessage = try c.decode(Int.self, forKey: .maxAttachmentsPerMessage)
        self.photoMaxLongEdgePx = try c.decode(Int.self, forKey: .photoMaxLongEdgePx)
        self.pageDefaultLimit = try c.decode(Int.self, forKey: .pageDefaultLimit)
        self.pageMaxLimit = try c.decode(Int.self, forKey: .pageMaxLimit)
        self.itemContentMaxBytes = try c.decodeIfPresent(Int.self, forKey: .itemContentMaxBytes)
        self.fsEditMaxBytes = try c.decode(Int.self, forKey: .fsEditMaxBytes)
        self.fsChunkBytes = try c.decodeIfPresent(Int.self, forKey: .fsChunkBytes)
        self.fsSearchDefaultLimit = try c.decodeIfPresent(Int.self, forKey: .fsSearchDefaultLimit)
        self.notifyHeartbeatMs = try c.decodeIfPresent(Int.self, forKey: .notifyHeartbeatMs)
        self.presenceReportIntervalMs = try c.decodeIfPresent(Int.self, forKey: .presenceReportIntervalMs)
        self.pushEscalateMs = try c.decodeIfPresent(Int.self, forKey: .pushEscalateMs)
        self.topicReposMax = try c.decodeIfPresent(Int.self, forKey: .topicReposMax)
        self.topicRepoNoteMaxChars = try c.decodeIfPresent(Int.self, forKey: .topicRepoNoteMaxChars)
        self.domainLogoMaxBytes = try c.decodeIfPresent(Int.self, forKey: .domainLogoMaxBytes)
        if self.resourceWarnPercent < -9007199254740991 { throw schemaViolation("resource_warn_percent must be at least -9007199254740991", at: c.codingPath + [CodingKeys.resourceWarnPercent]) }
        if self.resourceWarnPercent > 9007199254740991 { throw schemaViolation("resource_warn_percent must be at most 9007199254740991", at: c.codingPath + [CodingKeys.resourceWarnPercent]) }
        if self.resourceCriticalPercent < -9007199254740991 { throw schemaViolation("resource_critical_percent must be at least -9007199254740991", at: c.codingPath + [CodingKeys.resourceCriticalPercent]) }
        if self.resourceCriticalPercent > 9007199254740991 { throw schemaViolation("resource_critical_percent must be at most 9007199254740991", at: c.codingPath + [CodingKeys.resourceCriticalPercent]) }
        if self.attachmentMaxBytes < -9007199254740991 { throw schemaViolation("attachment_max_bytes must be at least -9007199254740991", at: c.codingPath + [CodingKeys.attachmentMaxBytes]) }
        if self.attachmentMaxBytes > 9007199254740991 { throw schemaViolation("attachment_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.attachmentMaxBytes]) }
        if self.maxAttachmentsPerMessage < -9007199254740991 { throw schemaViolation("max_attachments_per_message must be at least -9007199254740991", at: c.codingPath + [CodingKeys.maxAttachmentsPerMessage]) }
        if self.maxAttachmentsPerMessage > 9007199254740991 { throw schemaViolation("max_attachments_per_message must be at most 9007199254740991", at: c.codingPath + [CodingKeys.maxAttachmentsPerMessage]) }
        if self.photoMaxLongEdgePx < -9007199254740991 { throw schemaViolation("photo_max_long_edge_px must be at least -9007199254740991", at: c.codingPath + [CodingKeys.photoMaxLongEdgePx]) }
        if self.photoMaxLongEdgePx > 9007199254740991 { throw schemaViolation("photo_max_long_edge_px must be at most 9007199254740991", at: c.codingPath + [CodingKeys.photoMaxLongEdgePx]) }
        if self.pageDefaultLimit < -9007199254740991 { throw schemaViolation("page_default_limit must be at least -9007199254740991", at: c.codingPath + [CodingKeys.pageDefaultLimit]) }
        if self.pageDefaultLimit > 9007199254740991 { throw schemaViolation("page_default_limit must be at most 9007199254740991", at: c.codingPath + [CodingKeys.pageDefaultLimit]) }
        if self.pageMaxLimit < -9007199254740991 { throw schemaViolation("page_max_limit must be at least -9007199254740991", at: c.codingPath + [CodingKeys.pageMaxLimit]) }
        if self.pageMaxLimit > 9007199254740991 { throw schemaViolation("page_max_limit must be at most 9007199254740991", at: c.codingPath + [CodingKeys.pageMaxLimit]) }
        if let v = self.itemContentMaxBytes {
            if v <= 0 { throw schemaViolation("item_content_max_bytes must be more than 0", at: c.codingPath + [CodingKeys.itemContentMaxBytes]) }
            if v > 9007199254740991 { throw schemaViolation("item_content_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.itemContentMaxBytes]) }
        }
        if self.fsEditMaxBytes <= 0 { throw schemaViolation("fs_edit_max_bytes must be more than 0", at: c.codingPath + [CodingKeys.fsEditMaxBytes]) }
        if self.fsEditMaxBytes > 9007199254740991 { throw schemaViolation("fs_edit_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.fsEditMaxBytes]) }
        if let v = self.fsChunkBytes {
            if v <= 0 { throw schemaViolation("fs_chunk_bytes must be more than 0", at: c.codingPath + [CodingKeys.fsChunkBytes]) }
            if v > 9007199254740991 { throw schemaViolation("fs_chunk_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.fsChunkBytes]) }
        }
        if let v = self.fsSearchDefaultLimit {
            if v <= 0 { throw schemaViolation("fs_search_default_limit must be more than 0", at: c.codingPath + [CodingKeys.fsSearchDefaultLimit]) }
            if v > 9007199254740991 { throw schemaViolation("fs_search_default_limit must be at most 9007199254740991", at: c.codingPath + [CodingKeys.fsSearchDefaultLimit]) }
        }
        if let v = self.notifyHeartbeatMs {
            if v <= 0 { throw schemaViolation("notify_heartbeat_ms must be more than 0", at: c.codingPath + [CodingKeys.notifyHeartbeatMs]) }
            if v > 9007199254740991 { throw schemaViolation("notify_heartbeat_ms must be at most 9007199254740991", at: c.codingPath + [CodingKeys.notifyHeartbeatMs]) }
        }
        if let v = self.presenceReportIntervalMs {
            if v <= 0 { throw schemaViolation("presence_report_interval_ms must be more than 0", at: c.codingPath + [CodingKeys.presenceReportIntervalMs]) }
            if v > 9007199254740991 { throw schemaViolation("presence_report_interval_ms must be at most 9007199254740991", at: c.codingPath + [CodingKeys.presenceReportIntervalMs]) }
        }
        if let v = self.pushEscalateMs {
            if v <= 0 { throw schemaViolation("push_escalate_ms must be more than 0", at: c.codingPath + [CodingKeys.pushEscalateMs]) }
            if v > 9007199254740991 { throw schemaViolation("push_escalate_ms must be at most 9007199254740991", at: c.codingPath + [CodingKeys.pushEscalateMs]) }
        }
        if let v = self.topicReposMax {
            if v <= 0 { throw schemaViolation("topic_repos_max must be more than 0", at: c.codingPath + [CodingKeys.topicReposMax]) }
            if v > 9007199254740991 { throw schemaViolation("topic_repos_max must be at most 9007199254740991", at: c.codingPath + [CodingKeys.topicReposMax]) }
        }
        if let v = self.topicRepoNoteMaxChars {
            if v <= 0 { throw schemaViolation("topic_repo_note_max_chars must be more than 0", at: c.codingPath + [CodingKeys.topicRepoNoteMaxChars]) }
            if v > 9007199254740991 { throw schemaViolation("topic_repo_note_max_chars must be at most 9007199254740991", at: c.codingPath + [CodingKeys.topicRepoNoteMaxChars]) }
        }
        if let v = self.domainLogoMaxBytes {
            if v <= 0 { throw schemaViolation("domain_logo_max_bytes must be more than 0", at: c.codingPath + [CodingKeys.domainLogoMaxBytes]) }
            if v > 9007199254740991 { throw schemaViolation("domain_logo_max_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.domainLogoMaxBytes]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.resourceWarnPercent, forKey: .resourceWarnPercent)
        try c.encode(self.resourceCriticalPercent, forKey: .resourceCriticalPercent)
        try c.encode(self.attachmentMaxBytes, forKey: .attachmentMaxBytes)
        try c.encode(self.maxAttachmentsPerMessage, forKey: .maxAttachmentsPerMessage)
        try c.encode(self.photoMaxLongEdgePx, forKey: .photoMaxLongEdgePx)
        try c.encode(self.pageDefaultLimit, forKey: .pageDefaultLimit)
        try c.encode(self.pageMaxLimit, forKey: .pageMaxLimit)
        try c.encodeIfPresent(self.itemContentMaxBytes, forKey: .itemContentMaxBytes)
        try c.encode(self.fsEditMaxBytes, forKey: .fsEditMaxBytes)
        try c.encodeIfPresent(self.fsChunkBytes, forKey: .fsChunkBytes)
        try c.encodeIfPresent(self.fsSearchDefaultLimit, forKey: .fsSearchDefaultLimit)
        try c.encodeIfPresent(self.notifyHeartbeatMs, forKey: .notifyHeartbeatMs)
        try c.encodeIfPresent(self.presenceReportIntervalMs, forKey: .presenceReportIntervalMs)
        try c.encodeIfPresent(self.pushEscalateMs, forKey: .pushEscalateMs)
        try c.encodeIfPresent(self.topicReposMax, forKey: .topicReposMax)
        try c.encodeIfPresent(self.topicRepoNoteMaxChars, forKey: .topicRepoNoteMaxChars)
        try c.encodeIfPresent(self.domainLogoMaxBytes, forKey: .domainLogoMaxBytes)
    }
}

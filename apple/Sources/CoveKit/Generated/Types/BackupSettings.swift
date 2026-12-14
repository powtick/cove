// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Domain setting `backup`.
public struct BackupSettings: Codable, Hashable, Sendable {
    /// Back up every day.
    public var auto: Bool
    /// Where backups go, on the hub's device.
    public var path: String
    public var keepDaily: Int
    public var keepWeekly: Int

    public init(auto: Bool, path: String, keepDaily: Int, keepWeekly: Int) {
        self.auto = auto
        self.path = path
        self.keepDaily = keepDaily
        self.keepWeekly = keepWeekly
    }

    private enum CodingKeys: String, CodingKey {
        case auto
        case path
        case keepDaily = "keep_daily"
        case keepWeekly = "keep_weekly"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.auto = try c.decode(Bool.self, forKey: .auto)
        self.path = try c.decode(String.self, forKey: .path)
        self.keepDaily = try c.decode(Int.self, forKey: .keepDaily)
        self.keepWeekly = try c.decode(Int.self, forKey: .keepWeekly)
        if self.keepDaily < 1 { throw schemaViolation("keep_daily must be at least 1", at: c.codingPath + [CodingKeys.keepDaily]) }
        if self.keepDaily > 9007199254740991 { throw schemaViolation("keep_daily must be at most 9007199254740991", at: c.codingPath + [CodingKeys.keepDaily]) }
        if self.keepWeekly < 0 { throw schemaViolation("keep_weekly must be at least 0", at: c.codingPath + [CodingKeys.keepWeekly]) }
        if self.keepWeekly > 9007199254740991 { throw schemaViolation("keep_weekly must be at most 9007199254740991", at: c.codingPath + [CodingKeys.keepWeekly]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.auto, forKey: .auto)
        try c.encode(self.path, forKey: .path)
        try c.encode(self.keepDaily, forKey: .keepDaily)
        try c.encode(self.keepWeekly, forKey: .keepWeekly)
    }
}

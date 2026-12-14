// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// One resource sample of a device that runs a node. Only the latest is kept, in memory.
public struct Resources: Codable, Hashable, Sendable {
    public var cpu: Resources.Cpu
    public var memory: Resources.Memory
    /// The volume Cove's data is on.
    public var disk: Resources.Disk
    public var uptimeS: Int
    /// RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision.
    public var sampledAt: Timestamp

    public init(
        cpu: Resources.Cpu,
        memory: Resources.Memory,
        disk: Resources.Disk,
        uptimeS: Int,
        sampledAt: Timestamp
    ) {
        self.cpu = cpu
        self.memory = memory
        self.disk = disk
        self.uptimeS = uptimeS
        self.sampledAt = sampledAt
    }

    private enum CodingKeys: String, CodingKey {
        case cpu
        case memory
        case disk
        case uptimeS = "uptime_s"
        case sampledAt = "sampled_at"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.cpu = try c.decode(Resources.Cpu.self, forKey: .cpu)
        self.memory = try c.decode(Resources.Memory.self, forKey: .memory)
        self.disk = try c.decode(Resources.Disk.self, forKey: .disk)
        self.uptimeS = try c.decode(Int.self, forKey: .uptimeS)
        self.sampledAt = try c.decode(Timestamp.self, forKey: .sampledAt)
        if self.uptimeS < 0 { throw schemaViolation("uptime_s must be at least 0", at: c.codingPath + [CodingKeys.uptimeS]) }
        if self.uptimeS > 9007199254740991 { throw schemaViolation("uptime_s must be at most 9007199254740991", at: c.codingPath + [CodingKeys.uptimeS]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.cpu, forKey: .cpu)
        try c.encode(self.memory, forKey: .memory)
        try c.encode(self.disk, forKey: .disk)
        try c.encode(self.uptimeS, forKey: .uptimeS)
        try c.encode(self.sampledAt, forKey: .sampledAt)
    }

    public struct Cpu: Codable, Hashable, Sendable {
        /// Use of each core, percent.
        public var perCore: [Double]
        /// Load average over 1, 5 and 15 minutes.
        public var load: [Double]

        public init(perCore: [Double], load: [Double]) {
            self.perCore = perCore
            self.load = load
        }

        private enum CodingKeys: String, CodingKey {
            case perCore = "per_core"
            case load
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.perCore = try c.decode([Double].self, forKey: .perCore)
            self.load = try c.decode([Double].self, forKey: .load)
            for e0 in self.perCore {
                if e0 < 0.0 { throw schemaViolation("per_core elements must be at least 0", at: c.codingPath + [CodingKeys.perCore]) }
                if e0 > 100.0 { throw schemaViolation("per_core elements must be at most 100", at: c.codingPath + [CodingKeys.perCore]) }
            }
            if self.load.count < 3 { throw schemaViolation("load must have at least 3 elements", at: c.codingPath + [CodingKeys.load]) }
            if self.load.count > 3 { throw schemaViolation("load must have at most 3 elements", at: c.codingPath + [CodingKeys.load]) }
            for e0 in self.load {
                if e0 < 0.0 { throw schemaViolation("load elements must be at least 0", at: c.codingPath + [CodingKeys.load]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.perCore, forKey: .perCore)
            try c.encode(self.load, forKey: .load)
        }
    }

    public struct Memory: Codable, Hashable, Sendable {
        public var usedBytes: Int
        public var totalBytes: Int

        public init(usedBytes: Int, totalBytes: Int) {
            self.usedBytes = usedBytes
            self.totalBytes = totalBytes
        }

        private enum CodingKeys: String, CodingKey {
            case usedBytes = "used_bytes"
            case totalBytes = "total_bytes"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.usedBytes = try c.decode(Int.self, forKey: .usedBytes)
            self.totalBytes = try c.decode(Int.self, forKey: .totalBytes)
            if self.usedBytes < 0 { throw schemaViolation("used_bytes must be at least 0", at: c.codingPath + [CodingKeys.usedBytes]) }
            if self.usedBytes > 9007199254740991 { throw schemaViolation("used_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.usedBytes]) }
            if self.totalBytes < 0 { throw schemaViolation("total_bytes must be at least 0", at: c.codingPath + [CodingKeys.totalBytes]) }
            if self.totalBytes > 9007199254740991 { throw schemaViolation("total_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.totalBytes]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.usedBytes, forKey: .usedBytes)
            try c.encode(self.totalBytes, forKey: .totalBytes)
        }
    }

    /// The volume Cove's data is on.
    public struct Disk: Codable, Hashable, Sendable {
        public var usedBytes: Int
        public var totalBytes: Int
        public var freeBytes: Int

        public init(usedBytes: Int, totalBytes: Int, freeBytes: Int) {
            self.usedBytes = usedBytes
            self.totalBytes = totalBytes
            self.freeBytes = freeBytes
        }

        private enum CodingKeys: String, CodingKey {
            case usedBytes = "used_bytes"
            case totalBytes = "total_bytes"
            case freeBytes = "free_bytes"
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.usedBytes = try c.decode(Int.self, forKey: .usedBytes)
            self.totalBytes = try c.decode(Int.self, forKey: .totalBytes)
            self.freeBytes = try c.decode(Int.self, forKey: .freeBytes)
            if self.usedBytes < 0 { throw schemaViolation("used_bytes must be at least 0", at: c.codingPath + [CodingKeys.usedBytes]) }
            if self.usedBytes > 9007199254740991 { throw schemaViolation("used_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.usedBytes]) }
            if self.totalBytes < 0 { throw schemaViolation("total_bytes must be at least 0", at: c.codingPath + [CodingKeys.totalBytes]) }
            if self.totalBytes > 9007199254740991 { throw schemaViolation("total_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.totalBytes]) }
            if self.freeBytes < 0 { throw schemaViolation("free_bytes must be at least 0", at: c.codingPath + [CodingKeys.freeBytes]) }
            if self.freeBytes > 9007199254740991 { throw schemaViolation("free_bytes must be at most 9007199254740991", at: c.codingPath + [CodingKeys.freeBytes]) }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.usedBytes, forKey: .usedBytes)
            try c.encode(self.totalBytes, forKey: .totalBytes)
            try c.encode(self.freeBytes, forKey: .freeBytes)
        }
    }
}

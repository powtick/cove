// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginLogsResult: Codable, Hashable, Sendable {
    public var lines: [PluginLogsResult.Line]

    public init(lines: [PluginLogsResult.Line]) {
        self.lines = lines
    }

    private enum CodingKeys: String, CodingKey {
        case lines
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.lines = try c.decode([PluginLogsResult.Line].self, forKey: .lines)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.lines, forKey: .lines)
    }

    public struct Line: Codable, Hashable, Sendable {
        public var at: String
        public var text: String
        public var account: String?

        public init(at: String, text: String, account: String? = nil) {
            self.at = at
            self.text = text
            self.account = account
        }

        private enum CodingKeys: String, CodingKey {
            case at
            case text
            case account
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.at = try c.decode(String.self, forKey: .at)
            self.text = try c.decode(String.self, forKey: .text)
            self.account = try c.decodeIfPresent(String.self, forKey: .account)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.at, forKey: .at)
            try c.encode(self.text, forKey: .text)
            try c.encodeIfPresent(self.account, forKey: .account)
        }
    }
}

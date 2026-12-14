// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionSwitchServiceResult: Codable, Hashable, Sendable {
    public var pending: SessionSwitchServiceResult.Pending

    public init(pending: SessionSwitchServiceResult.Pending) {
        self.pending = pending
    }

    private enum CodingKeys: String, CodingKey {
        case pending
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.pending = try c.decode(SessionSwitchServiceResult.Pending.self, forKey: .pending)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.pending, forKey: .pending)
    }

    public struct Pending: Codable, Hashable, Sendable {
        /// `null`: the agent's own subscription.
        public var service: String?
        public var model: String?
        public var effort: String?

        public init(service: String?, model: String? = nil, effort: String? = nil) {
            self.service = service
            self.model = model
            self.effort = effort
        }

        private enum CodingKeys: String, CodingKey {
            case service
            case model
            case effort
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.service = try c.decodeNullable(String.self, forKey: .service)
            self.model = try c.decodeIfPresent(String.self, forKey: .model)
            self.effort = try c.decodeIfPresent(String.self, forKey: .effort)
            if let v = self.service {
                if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
            }
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeNullable(self.service, forKey: .service)
            try c.encodeIfPresent(self.model, forKey: .model)
            try c.encodeIfPresent(self.effort, forKey: .effort)
        }
    }
}

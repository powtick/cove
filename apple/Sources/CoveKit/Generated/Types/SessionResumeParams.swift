// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct SessionResumeParams: Codable, Hashable, Sendable {
    /// Client-made UUIDv7. Repeating it with the same params returns the first result; with other
    /// params, `idempotency_mismatch`.
    public var requestID: String
    public var session: String
    /// Where to continue if the original checkout cannot be restored. A new branch uses the
    /// original name and path, starting at the main checkout. Open enum: unknown values must be
    /// accepted and kept. Values starting with `_` are reserved for extensions.
    public var location: SessionResumeParams.Location?
    /// `null`: the agent's own subscription.
    public var service: Patch<String>
    /// Launch settings by ABP `bridge.lifecycle@1` parameter name (model, permission mode, …).
    public var config: [String: String]?
    public var firstInput: FirstInput?

    public init(
        requestID: String,
        session: String,
        location: SessionResumeParams.Location? = nil,
        service: Patch<String> = .absent,
        config: [String: String]? = nil,
        firstInput: FirstInput? = nil
    ) {
        self.requestID = requestID
        self.session = session
        self.location = location
        self.service = service
        self.config = config
        self.firstInput = firstInput
    }

    private enum CodingKeys: String, CodingKey {
        case requestID = "request_id"
        case session
        case location
        case service
        case config
        case firstInput = "first_input"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.requestID = try c.decode(String.self, forKey: .requestID)
        self.session = try c.decode(String.self, forKey: .session)
        self.location = try c.decodeIfPresent(SessionResumeParams.Location.self, forKey: .location)
        self.service = try c.decodePatch(String.self, forKey: .service)
        self.config = try c.decodeIfPresent([String: String].self, forKey: .config)
        self.firstInput = try c.decodeIfPresent(FirstInput.self, forKey: .firstInput)
        if self.requestID.utf16.count < 1 { throw schemaViolation("request_id must have at least 1 characters", at: c.codingPath + [CodingKeys.requestID]) }
        if self.session.utf16.count < 1 { throw schemaViolation("session must have at least 1 characters", at: c.codingPath + [CodingKeys.session]) }
        if case .value(let v) = self.service {
            if v.utf16.count < 1 { throw schemaViolation("service must have at least 1 characters", at: c.codingPath + [CodingKeys.service]) }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.requestID, forKey: .requestID)
        try c.encode(self.session, forKey: .session)
        try c.encodeIfPresent(self.location, forKey: .location)
        try c.encodePatch(self.service, forKey: .service)
        try c.encodeIfPresent(self.config, forKey: .config)
        try c.encodeIfPresent(self.firstInput, forKey: .firstInput)
    }

    /// Where to continue if the original checkout cannot be restored. A new branch uses the
    /// original name and path, starting at the main checkout. Open enum: unknown values must be
    /// accepted and kept. Values starting with `_` are reserved for extensions.
    public struct Location: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral, CustomStringConvertible {
        public var rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public init(stringLiteral value: String) {
            self.rawValue = value
        }

        public init(from decoder: any Decoder) throws {
            self.rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.singleValueContainer()
            try c.encode(rawValue)
        }

        public var description: String { rawValue }

        /// `main`
        public static let main = Location(rawValue: "main")
        /// `new_branch`
        public static let newBranch = Location(rawValue: "new_branch")

        /// The values this version knows.
        public static let knownValues: [Location] = [.main, .newBranch]

        /// Whether this version knows the value.
        public var isKnown: Bool { Self.knownValues.contains(self) }
    }
}

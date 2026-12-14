// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct RequestGetResult: Codable, Hashable, Sendable {
    public var state: RequestState
    /// `_cove/…` or an ABP method.
    public var op: String
    /// For a pairing or node join code before expiry, whether redemption committed. The issuing
    /// request itself remains done.
    public var codeUsed: Bool?
    public var result: JSONValue?
    public var error: CoveErrorData?

    public init(
        state: RequestState,
        op: String,
        codeUsed: Bool? = nil,
        result: JSONValue? = nil,
        error: CoveErrorData? = nil
    ) {
        self.state = state
        self.op = op
        self.codeUsed = codeUsed
        self.result = result
        self.error = error
    }

    private enum CodingKeys: String, CodingKey {
        case state
        case op
        case codeUsed = "code_used"
        case result
        case error
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.state = try c.decode(RequestState.self, forKey: .state)
        self.op = try c.decode(String.self, forKey: .op)
        self.codeUsed = try c.decodeIfPresent(Bool.self, forKey: .codeUsed)
        self.result = try c.decodeJSONIfPresent(forKey: .result)
        self.error = try c.decodeIfPresent(CoveErrorData.self, forKey: .error)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.state, forKey: .state)
        try c.encode(self.op, forKey: .op)
        try c.encodeIfPresent(self.codeUsed, forKey: .codeUsed)
        try c.encodeIfPresent(self.result, forKey: .result)
        try c.encodeIfPresent(self.error, forKey: .error)
    }
}

import AgentBridgeKit
import Foundation

/// Structured error returned by the hub over `/abp` JSON-RPC or HTTP endpoints (`docs/architecture/api.md` §1.7).
public struct CoveRPCError: Error, Hashable, Sendable {
    /// ABP JSON-RPC error class code (or negative HTTP status code for HTTP errors).
    public let code: Int
    /// Human-readable message from the server (unstable; do not switch on this).
    public let message: String
    /// Typed Cove error payload when `data` conforms to ``CoveErrorData``.
    public let data: CoveErrorData?
    /// Raw JSON `data` payload preserved verbatim for unknown/extension fields.
    public let rawData: JSONValue?

    public init(code: Int, message: String, data: CoveErrorData? = nil, rawData: JSONValue? = nil) {
        self.code = code
        self.message = message
        self.data = data
        self.rawData = rawData
    }

    public init(rpcError: RPCError) {
        self.code = rpcError.code
        self.message = rpcError.message
        self.rawData = rpcError.data
        if let raw = rpcError.data {
            self.data = try? raw.decode(as: CoveErrorData.self)
        } else {
            self.data = nil
        }
    }

    /// Parses a hub HTTP error body (`{ "error": { "name", "retryable", ... } }`).
    public static func fromHTTPBody(_ body: Data, statusCode: Int) -> CoveRPCError {
        if let decoded = try? JSONDecoder().decode(HttpErrorBody.self, from: body) {
            return CoveRPCError(
                code: -statusCode,
                message: decoded.error.message ?? decoded.error.name,
                data: decoded.error,
                rawData: try? JSONValue(encoding: decoded.error)
            )
        }
        if let raw = try? JSONDecoder().decode(JSONValue.self, from: body),
            case .object(let root) = raw,
            let errorValue = root["error"]
        {
            let parsed = try? errorValue.decode(as: CoveErrorData.self)
            let msg = parsed?.message ?? errorValue["message"]?.stringValue ?? "HTTP \(statusCode)"
            return CoveRPCError(code: -statusCode, message: msg, data: parsed, rawData: errorValue)
        }
        return CoveRPCError(code: -statusCode, message: "HTTP \(statusCode)")
    }

    /// Stable snake_case Cove error name (`data.name`).
    public var name: String? {
        data?.name ?? rawData?["name"]?.stringValue
    }

    /// Checks whether this error matches a generated ``CoveErrorName``.
    public func matches(_ expected: CoveErrorName) -> Bool {
        name == expected.rawValue
    }

    /// Whether retrying the exact same request may succeed.
    public var isRetryable: Bool {
        data?.retryable ?? rawData?["retryable"]?.boolValue ?? false
    }

    /// Minimum required client version reported by `client_outdated`.
    public var minClientVersion: String? {
        data?.minVersion
    }

    /// Supported `_cove` API versions reported by `unsupported_version`.
    public var supportedAPIVersions: [Int]? {
        data?.api
    }

    /// Request identifier returned by `result_unknown` for follow-up `_cove/request/get`.
    public var unknownRequestID: String? {
        data?.requestID
    }

    /// Current object snapshot returned alongside `conflict`.
    public var conflictCurrent: JSONValue? {
        data?.current
    }

    /// Retry-after interval in seconds for `rate_limited`.
    public var retryAfterSeconds: Int? {
        data?.retryAfterS
    }

    /// Whether the hub rejected this client's credential (`credential_revoked` / `invalid_credentials`).
    /// Both mean the domain must be paired again; there is no login to retry.
    public var isCredentialRejection: Bool {
        name == CoveErrorName.credentialRevoked.rawValue || name == CoveErrorName.invalidCredentials.rawValue
    }
}

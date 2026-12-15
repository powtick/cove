import Foundation

/// Transport-layer limits shared across WebSocket implementations.
enum WebSocketTransportLimits {
    /// Maximum size in bytes of a single WebSocket message exchanged with the hub (32 MiB).
    ///
    /// Matches `HUB_WS_MAX_MESSAGE_BYTES` in `backend/src/shared/constants.ts`. One WebSocket
    /// message carries a whole ABP frame (up to `Frame.defaultMaxPayload` + `Frame.headerLength`),
    /// so the transport limit must not be below that.
    static let maximumMessageBytes = 32 * 1_024 * 1_024
}

/// Reason a WebSocket transport closed.
public enum TransportClose: Hashable, Sendable {
    case normal
    case unauthorized(errorName: String?)
    case tlsPinMismatch
    case network(String)
}

/// Events emitted by an active ``WebSocketConnection``.
public enum TransportEvent: Hashable, Sendable {
    case opened
    case binary(Data)
    case closed(TransportClose)
}

/// One open WebSocket stream to a domain hub.
public protocol WebSocketConnection: Sendable {
    var events: AsyncStream<TransportEvent> { get }
    func send(_ data: Data) async throws
    func close(code: Int, reason: String?) async
}

/// Factory that dials a pinned WSS connection carrying a bearer token in `Authorization`.
public protocol WebSocketTransport: Sendable {
    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection
}

/// An HTTPS request sent to a hub over the same SPKI-pinned TLS verification as WebSocket.
public struct HTTPRequest: Hashable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    public let method: String
    public let path: String
    public let headers: [String: String]
    public let body: Data?
    public let bearerToken: String?

    public init(
        method: String,
        path: String,
        headers: [String: String] = [:],
        body: Data? = nil,
        bearerToken: String? = nil
    ) {
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body
        self.bearerToken = bearerToken
    }

    public var description: String {
        let auth = bearerToken == nil ? "none" : "<redacted>"
        return "HTTPRequest(\(method) \(path), auth: \(auth), bodyBytes: \(body?.count ?? 0))"
    }

    public var debugDescription: String { description }
}

/// An HTTPS response returned by a hub.
public struct HTTPResponse: Hashable, Sendable {
    public let statusCode: Int
    public let headers: [String: String]
    public let body: Data

    public init(statusCode: Int, headers: [String: String] = [:], body: Data = Data()) {
        self.statusCode = statusCode
        self.headers = headers
        self.body = body
    }

    /// Case-insensitive header lookup.
    public func header(_ name: String) -> String? {
        let target = name.lowercased()
        for (key, value) in headers where key.lowercased() == target {
            return value
        }
        return nil
    }
}

/// Factory that performs pinned HTTPS requests to a domain hub.
public protocol HTTPTransport: Sendable {
    func send(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse
}

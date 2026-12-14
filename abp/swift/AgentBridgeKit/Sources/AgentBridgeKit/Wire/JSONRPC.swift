import Foundation

/// A JSON-RPC request id: a string or an integer. Fractional ids and integers outside the safe
/// range are refused.
public enum RequestID: Hashable, Sendable, Codable, ExpressibleByIntegerLiteral, ExpressibleByStringLiteral,
    CustomStringConvertible
{
    case int(Int)
    case string(String)

    public init(integerLiteral value: Int) { self = .int(value) }
    public init(stringLiteral value: String) { self = .string(value) }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let value = try? c.decode(String.self) {
            self = .string(value)
        } else {
            let value = try c.decode(JSONValue.self)
            guard let int = value.intValue else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "id must be a string or an integer")
            }
            self = .int(int)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .int(let value): try c.encode(value)
        case .string(let value): try c.encode(value)
        }
    }

    /// The id as JSON.
    public var json: JSONValue {
        switch self {
        case .int(let value): return .number(Double(value))
        case .string(let value): return .string(value)
        }
    }

    public var description: String {
        switch self {
        case .int(let value): return String(value)
        case .string(let value): return value
        }
    }
}

/// A JSON-RPC error object. ABP errors carry an ``ErrorData`` in `data`, whose `name` is the
/// stable part.
public struct RPCError: Error, Hashable, Sendable, Codable {
    /// The error code.
    public var code: Int
    /// A short description for people.
    public var message: String
    /// More data; for ABP errors an ``ErrorData``.
    public var data: JSONValue?

    public init(code: Int, message: String, data: JSONValue? = nil) {
        self.code = code
        self.message = message
        self.data = data
    }

    /// `data` as ABP's ``ErrorData``, when it is one.
    public var errorData: ErrorData? { try? data?.decode(as: ErrorData.self) }

    /// The stable error name (`data.name`), when there is one.
    public var name: String? { errorData?.name }

    /// Invalid JSON was received.
    public static let parseError = -32700
    /// The JSON sent is not a valid request object.
    public static let invalidRequest = -32600
    /// The method does not exist or is not available.
    public static let methodNotFound = -32601
    /// Invalid method parameters.
    public static let invalidParams = -32602
    /// Internal error.
    public static let internalError = -32603

    private enum CodingKeys: String, CodingKey {
        case code, message, data
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let code = try c.decode(JSONValue.self, forKey: .code)
        guard let int = code.intValue else {
            throw DecodingError.dataCorruptedError(forKey: .code, in: c, debugDescription: "`error.code` must be an integer")
        }
        self.code = int
        message = try c.decode(String.self, forKey: .message)
        data = try c.decodeJSONIfPresent(forKey: .data)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(code, forKey: .code)
        try c.encode(message, forKey: .message)
        try c.encodeIfPresent(data, forKey: .data)
    }
}

/// Why a JSON-RPC payload was refused.
public enum WireError: Error, Hashable, Sendable, CustomStringConvertible {
    /// Not UTF-8 JSON.
    case json(String)
    /// JSON, but not a JSON-RPC message.
    case invalid(String)

    public var description: String {
        switch self {
        case .json(let message), .invalid(let message): return message
        }
    }
}

/// One JSON-RPC 2.0 message. Members a receiver does not know are ignored.
public enum RPCMessage: Hashable, Sendable {
    /// A request: expects a response with the same id.
    case request(id: RequestID, method: String, params: JSONValue?)
    /// A notification: no id, no response.
    case notification(method: String, params: JSONValue?)
    /// A response; `id` is `nil` only when the request's id could not be determined.
    case response(id: RequestID?, outcome: Result<JSONValue, RPCError>)

    /// Parses one message from its JSON. Parameters must be an object or an array.
    public init(json value: JSONValue) throws(WireError) {
        guard case .object(let message) = value else { throw .invalid("message is not an object") }
        guard message["jsonrpc"] == .string("2.0") else { throw .invalid("missing or wrong `jsonrpc` version") }
        var params: JSONValue?
        if let p = message["params"] {
            switch p {
            case .object, .array: params = p
            default: throw .invalid("`params` must be an object or array")
            }
        }
        // nil: absent; .some(nil): null.
        var id: RequestID??
        if let raw = message["id"] {
            switch raw {
            case .null: id = .some(nil)
            case .string(let value): id = .some(.string(value))
            default:
                guard let int = raw.intValue else { throw .invalid("id must be a string, an integer or null") }
                id = .some(.int(int))
            }
        }
        if let method = message["method"] {
            guard case .string(let method) = method else { throw .invalid("`method` must be a string") }
            switch id {
            case .none: self = .notification(method: method, params: params)
            case .some(.none): throw .invalid("request id must not be null")
            case .some(.some(let id)): self = .request(id: id, method: method, params: params)
            }
            return
        }
        guard let id else { throw .invalid("response without `id`") }
        switch (message["result"], message["error"]) {
        case (let result?, nil):
            self = .response(id: id, outcome: .success(result))
        case (nil, let error?):
            guard case .object(let object) = error else { throw .invalid("`error` must be an object") }
            guard let code = object["code"]?.intValue else { throw .invalid("`error.code` must be an integer") }
            guard case .string(let text)? = object["message"] else { throw .invalid("`error.message` must be a string") }
            self = .response(id: id, outcome: .failure(RPCError(code: code, message: text, data: object["data"])))
        default:
            throw .invalid("response must have exactly one of `result` and `error`")
        }
    }

    /// The message as JSON.
    public var json: JSONValue {
        var out: JSONObject = ["jsonrpc": "2.0"]
        switch self {
        case .request(let id, let method, let params):
            out["id"] = id.json
            out["method"] = .string(method)
            if let params { out["params"] = params }
        case .notification(let method, let params):
            out["method"] = .string(method)
            if let params { out["params"] = params }
        case .response(let id, let outcome):
            out["id"] = id?.json ?? .null
            switch outcome {
            case .success(let result):
                out["result"] = result
            case .failure(let error):
                var object: JSONObject = ["code": .number(Double(error.code)), "message": .string(error.message)]
                if let data = error.data { object["data"] = data }
                out["error"] = .object(object)
            }
        }
        return .object(out)
    }

    /// The message as compact UTF-8 JSON.
    public var encoded: Data {
        // A JSONValue holds no value that cannot be written except non-finite numbers, which
        // JSON parsing never produces.
        (try? json.serialized()) ?? Data("null".utf8)
    }
}

/// What one JSON-RPC payload holds: one message or a batch. ABP does not support batches; a
/// receiver answers them with an error.
public enum RPCPacket: Hashable, Sendable {
    case single(RPCMessage)
    case batch([RPCMessage])

    /// Parses a payload: strict UTF-8, then JSON, then the message shape.
    public init(parsing data: Data) throws(WireError) {
        guard String(data: data, encoding: .utf8) != nil else { throw .json("payload is not valid UTF-8") }
        // JSON text has no byte order mark (Foundation would skip one).
        guard !data.starts(with: [0xEF, 0xBB, 0xBF]) else { throw .json("payload starts with a byte order mark") }
        let value: JSONValue
        do {
            value = try JSONValue(parsing: data)
        } catch {
            throw .json("payload is not JSON")
        }
        if case .array(let elements) = value {
            guard !elements.isEmpty else { throw .invalid("empty batch") }
            var messages: [RPCMessage] = []
            for element in elements { messages.append(try RPCMessage(json: element)) }
            self = .batch(messages)
        } else {
            self = .single(try RPCMessage(json: value))
        }
    }
}

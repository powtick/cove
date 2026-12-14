import Foundation

/// A coding key made from any string, for members whose names are not known in advance.
public struct AnyCodingKey: CodingKey, Hashable, Sendable {
    public var stringValue: String
    public var intValue: Int?

    public init(_ string: String) {
        stringValue = string
        intValue = nil
    }

    public init?(stringValue: String) {
        self.init(stringValue)
    }

    public init?(intValue: Int) {
        stringValue = String(intValue)
        self.intValue = intValue
    }
}

/// The error for a value that breaks a constraint of its schema.
public func schemaViolation(_ message: String, at path: [any CodingKey]) -> DecodingError {
    .dataCorrupted(DecodingError.Context(codingPath: path, debugDescription: message))
}

extension KeyedDecodingContainer {
    /// A field that may be absent, `null` or a value.
    public func decodePatch<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> Patch<T> {
        guard contains(key) else { return .absent }
        if try decodeNil(forKey: key) { return .null }
        return .value(try decode(T.self, forKey: key))
    }

    /// A field that must be present and may be `null`.
    public func decodeNullable<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> T? {
        guard contains(key) else {
            throw DecodingError.keyNotFound(key, .init(codingPath: codingPath, debugDescription: "\(key.stringValue) is required"))
        }
        if try decodeNil(forKey: key) { return nil }
        return try decode(T.self, forKey: key)
    }

    /// An optional JSON value: absent is `nil`, an explicit `null` is `.null`.
    public func decodeJSONIfPresent(forKey key: Key) throws -> JSONValue? {
        guard contains(key) else { return nil }
        return try decode(JSONValue.self, forKey: key)
    }

    /// Bytes written as standard base64 with padding.
    public func decodeBase64(forKey key: Key) throws -> Data {
        let text = try decode(String.self, forKey: key)
        guard let data = Data(base64Encoded: text) else {
            throw schemaViolation("\(key.stringValue) is not base64", at: codingPath + [key])
        }
        return data
    }

    /// Optional bytes written as standard base64 with padding.
    public func decodeBase64IfPresent(forKey key: Key) throws -> Data? {
        guard contains(key), try !decodeNil(forKey: key) else { return nil }
        return try decodeBase64(forKey: key)
    }
}

extension KeyedEncodingContainer {
    public mutating func encodePatch<T: Encodable>(_ value: Patch<T>, forKey key: Key) throws {
        switch value {
        case .absent: break
        case .null: try encodeNil(forKey: key)
        case .value(let value): try encode(value, forKey: key)
        }
    }

    public mutating func encodeNullable<T: Encodable>(_ value: T?, forKey key: Key) throws {
        if let value { try encode(value, forKey: key) } else { try encodeNil(forKey: key) }
    }

    public mutating func encodeBase64(_ value: Data, forKey key: Key) throws {
        try encode(value.base64EncodedString(), forKey: key)
    }

    public mutating func encodeBase64IfPresent(_ value: Data?, forKey key: Key) throws {
        if let value { try encodeBase64(value, forKey: key) }
    }
}

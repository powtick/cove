import Foundation

/// Any JSON value.
///
/// Values that ABP carries verbatim (tool input, extension data, unknown variants) are `JSONValue`s.
/// Two values are equal when they are equal as JSON: object members compare whatever their order,
/// numbers by value (`1` equals `1.0`).
public enum JSONValue: Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])
}

/// A JSON object.
public typealias JSONObject = [String: JSONValue]

extension JSONValue: Codable {
    public init(from decoder: any Decoder) throws {
        // Decoding from a parsed value (``decode(as:)``, ``init(parsing:)``): it is the value.
        if let tree = decoder as? JSONTreeDecoder {
            self = tree.value
            return
        }
        // Another decoder says nothing of what comes next: each kind is tried in turn, the
        // commonest first. A string is never a Boolean or a number to any decoder.
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let value = try? c.decode(String.self) {
            self = .string(value)
        } else if let value = try? c.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? c.decode(Double.self) {
            self = .number(value)
        } else if let value = try? c.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            self = .array(try c.decode([JSONValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null:
            try c.encodeNil()
        case .bool(let value):
            try c.encode(value)
        case .number(let value):
            // Integers are written without a fraction, as JavaScript writes them.
            if value.rounded() == value, abs(value) <= JSONValue.maxSafeInteger {
                try c.encode(Int64(value))
            } else {
                try c.encode(value)
            }
        case .string(let value):
            try c.encode(value)
        case .array(let value):
            try c.encode(value)
        case .object(let value):
            try c.encode(value)
        }
    }

    /// The largest integer a JSON number holds exactly in JavaScript, `2^53 - 1`.
    public static let maxSafeInteger: Double = 9_007_199_254_740_991
}

extension JSONValue {
    /// The member of an object, or `nil` for other values and absent members.
    public subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    /// The element of an array, or `nil` for other values and out-of-range indices.
    public subscript(index: Int) -> JSONValue? {
        if case .array(let array) = self, array.indices.contains(index) { return array[index] }
        return nil
    }

    /// The string, if this is one.
    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    /// The number, if this is one.
    public var doubleValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    /// The number, if this is an integer within the safe range.
    public var intValue: Int? {
        if case .number(let value) = self, value.rounded() == value, abs(value) <= JSONValue.maxSafeInteger {
            return Int(value)
        }
        return nil
    }

    /// The Boolean, if this is one.
    public var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    /// The elements, if this is an array.
    public var arrayValue: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    /// The members, if this is an object.
    public var objectValue: JSONObject? {
        if case .object(let value) = self { return value }
        return nil
    }

    /// Whether this is `null`.
    public var isNull: Bool { self == .null }
}

extension JSONValue {
    /// Parses JSON text, in one pass (see `JSONParser` for what it accepts).
    public init(parsing data: Data) throws {
        self = try JSONParser.parse(data)
    }

    /// The JSON form of an encodable value.
    public init<T: Encodable>(encoding value: T) throws {
        if let json = value as? JSONValue {
            self = json
            return
        }
        self = try JSONValue(parsing: JSONValue.encoder().encode(value))
    }

    /// Decodes a value of type `T` from this JSON, as `JSONDecoder` decodes its text, without
    /// writing the text.
    public func decode<T: Decodable>(as type: T.Type = T.self) throws -> T {
        try JSONTreeDecoder.decode(T.self, from: self, at: [])
    }

    /// Compact JSON text, object members sorted by key.
    public func serialized() throws -> Data {
        try JSONValue.encoder().encode(self)
    }

    /// The encoder ABP uses: compact, keys sorted, `/` not escaped.
    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return encoder
    }
}

/// Whether two values are equal as JSON, whatever the order of object members.
public func jsonEqual(_ a: JSONValue, _ b: JSONValue) -> Bool {
    a == b
}

/// Whether two encodable values have the same JSON form. Values that cannot be encoded are not
/// equal to anything.
public func jsonEqual<A: Encodable, B: Encodable>(_ a: A, _ b: B) -> Bool {
    guard let x = try? JSONValue(encoding: a), let y = try? JSONValue(encoding: b) else { return false }
    return x == y
}

extension JSONValue: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByFloatLiteral, ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
    public init(nilLiteral: ()) { self = .null }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(stringLiteral value: String) { self = .string(value) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }

    public init(dictionaryLiteral elements: (String, JSONValue)...) {
        self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last }))
    }
}

extension JSONValue: CustomStringConvertible {
    /// Compact JSON text.
    public var description: String {
        (try? serialized()).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }
}

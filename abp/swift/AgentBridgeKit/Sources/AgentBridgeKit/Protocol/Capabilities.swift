/// A capability key, `capability.id@major` (for example `session.steering@1`).
public struct CapabilityKey: Hashable, Sendable, CustomStringConvertible {
    /// Capability id without the major version, for example `session.steering`.
    public let id: String
    /// Major version, at least 1.
    public let major: Int

    /// Parses the wire form. Returns `nil` when it is malformed.
    public init?(_ string: String) {
        guard let at = string.lastIndex(of: "@") else { return nil }
        let id = String(string[..<at])
        let majorText = string[string.index(after: at)...]
        guard CapabilityKey.isValidID(id), let first = majorText.first, first != "0",
            majorText.allSatisfy({ $0.isASCII && $0.isNumber }), majorText.count <= 10,
            let major = Int(majorText), major <= Int(UInt32.max)
        else { return nil }
        self.id = id
        self.major = major
    }

    /// A key from its parts. Returns `nil` when `id` is malformed or `major` is out of range.
    public init?(id: String, major: Int) {
        guard CapabilityKey.isValidID(id), major >= 1, major <= Int(UInt32.max) else { return nil }
        self.id = id
        self.major = major
    }

    public var description: String { "\(id)@\(major)" }

    /// `_?[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*`
    static func isValidID(_ id: String) -> Bool {
        var segments = id.split(separator: ".", omittingEmptySubsequences: false)
        guard !segments.isEmpty else { return false }
        if segments[0].hasPrefix("_") { segments[0] = segments[0].dropFirst() }
        return segments.allSatisfy { segment in
            guard let first = segment.unicodeScalars.first, ("a"..."z").contains(first) else { return false }
            return segment.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" }
        }
    }
}

/// A capability map: key `capability.id@major`, value the parameter object (empty when there are
/// none). A capability that is not supported is absent.
///
/// Decoding drops malformed entries (a key that is not a capability key, a value that is not an
/// object) instead of failing, as every receiver does.
public struct Capabilities: Hashable, Sendable, Codable, ExpressibleByDictionaryLiteral {
    /// The entries by key.
    public private(set) var entries: [String: JSONObject]

    /// No capabilities.
    public init() {
        entries = [:]
    }

    /// The well-formed entries of `entries`.
    public init(_ entries: [String: JSONObject]) {
        self.entries = entries.filter { CapabilityKey($0.key) != nil }
    }

    public init(dictionaryLiteral elements: (String, JSONObject)...) {
        self.init(Dictionary(elements, uniquingKeysWith: { _, last in last }))
    }

    /// The keys, sorted.
    public var keys: [String] { entries.keys.sorted() }

    /// Whether there are none.
    public var isEmpty: Bool { entries.isEmpty }

    /// The parameters of a capability, if supported. Setting a malformed key does nothing.
    public subscript(key: String) -> JSONObject? {
        get { entries[key] }
        set {
            guard CapabilityKey(key) != nil else { return }
            entries[key] = newValue
        }
    }

    /// The parameters of `id@major`, if supported.
    public func params(_ id: String, major: Int) -> JSONObject? {
        entries["\(id)@\(major)"]
    }

    /// Whether `key` is supported.
    public func supports(_ key: String) -> Bool {
        entries[key] != nil
    }

    /// Whether `id@major` is supported.
    public func supports(_ id: String, major: Int) -> Bool {
        params(id, major: major) != nil
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyCodingKey.self)
        var entries: [String: JSONObject] = [:]
        for key in c.allKeys where CapabilityKey(key.stringValue) != nil {
            if case .object(let params) = try c.decode(JSONValue.self, forKey: key) {
                entries[key.stringValue] = params
            }
        }
        self.entries = entries
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: AnyCodingKey.self)
        for (key, params) in entries {
            try c.encode(params, forKey: AnyCodingKey(key))
        }
    }
}

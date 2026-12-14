import Foundation

/// Reads JSON text into a ``JSONValue`` in one pass, looking at each token once.
///
/// It accepts what Foundation's `JSONDecoder` accepted when it decoded a `JSONValue`, and refuses
/// what it refused:
///
/// - UTF-8 text, with a byte order mark skipped. Text in UTF-16 or UTF-32 (a NUL among the first
///   four bytes, or their byte order mark) goes to Foundation as before.
/// - Strings: invalid UTF-8, a control character below U+0020, an unknown escape and a surrogate
///   escape that is not half of a pair are refused.
/// - Numbers: the JSON grammar only (no `+`, no leading zero, no `.5` or `1.`); a number too large
///   for a `Double`, or one that is not zero but rounds to zero, is refused. `-0` stays `-0`.
/// - Objects keep the first of members with the same name. A later one's value is never read,
///   so only its structure is checked: where its strings and numbers end, not what they hold.
/// - One comma after the last element of an array or object is allowed.
/// - Arrays and objects nest 512 deep at most.
///
/// Open arrays and objects are kept on a stack of the parser's own, not read by recursion, so how
/// deep they may nest does not depend on the stack of the thread it runs on.
struct JSONParser {
    /// How deep arrays and objects may nest.
    static let maxDepth = 512

    struct Failure: Error, CustomStringConvertible {
        let message: String
        let offset: Int
        var description: String { "\(message) at byte \(offset)" }
    }

    /// Parses `data`; throws a `DecodingError.dataCorrupted` when it is not JSON.
    static func parse(_ data: Data) throws -> JSONValue {
        if !looksLikeUTF8(data) {
            // UTF-16 or UTF-32 text: Foundation detects and converts it.
            return try JSONDecoder().decode(JSONValue.self, from: data)
        }
        do {
            return try data.withUnsafeBytes { raw in
                var parser = JSONParser(raw.bindMemory(to: UInt8.self))
                return try parser.document()
            }
        } catch let failure as Failure {
            throw DecodingError.dataCorrupted(DecodingError.Context(codingPath: [], debugDescription: "The given data was not valid JSON: \(failure)."))
        }
    }

    /// False for text that starts with a UTF-16 or UTF-32 byte order mark or has a NUL among its
    /// first four bytes (JSON text in UTF-8 starts with two ASCII characters that are not NUL).
    private static func looksLikeUTF8(_ data: Data) -> Bool {
        let head = Array(data.prefix(4))
        if head.starts(with: [0xFE, 0xFF]) || head.starts(with: [0xFF, 0xFE]) { return false }
        return !head.contains(0)
    }

    private let bytes: UnsafeBufferPointer<UInt8>
    private var at = 0
    private var depth = 0
    /// The bytes of a string with escapes, reused from string to string.
    private var scratch: [UInt8] = []

    private init(_ bytes: UnsafeBufferPointer<UInt8>) {
        self.bytes = bytes
    }

    private func fail(_ message: String) -> Failure {
        Failure(message: message, offset: at)
    }

    private mutating func document() throws(Failure) -> JSONValue {
        if bytes.starts(with: [0xEF, 0xBB, 0xBF]) { at = 3 }
        skipSpace()
        let value = try self.value()
        skipSpace()
        guard at == bytes.count else { throw fail("unexpected text after the value") }
        return value
    }

    private mutating func skipSpace() {
        while at < bytes.count {
            switch bytes[at] {
            case 0x20, 0x09, 0x0A, 0x0D: at += 1
            default: return
            }
        }
    }

    /// An array or object being read: its elements or members so far, and the name of the member
    /// whose value comes next.
    private struct Container {
        let isObject: Bool
        var elements: [JSONValue] = []
        var members: [String: JSONValue] = [:]
        var name = ""

        var closing: UInt8 { isObject ? UInt8(ascii: "}") : UInt8(ascii: "]") }
        var value: JSONValue { isObject ? .object(members) : .array(elements) }

        mutating func add(_ value: JSONValue) {
            if isObject { members[name] = value } else { elements.append(value) }
        }
    }

    private mutating func value() throws(Failure) -> JSONValue {
        // The arrays and objects the value being read is in, innermost last.
        var open: [Container] = []
        while true {
            guard at < bytes.count else { throw fail("unexpected end of text") }
            var value: JSONValue
            switch bytes[at] {
            case UInt8(ascii: "{"), UInt8(ascii: "["):
                var container = Container(isObject: bytes[at] == UInt8(ascii: "{"))
                try enter()
                at += 1
                skipSpace()
                if try nextElement(of: &container, first: true) {
                    open.append(container)
                    continue
                }
                value = container.value
            case UInt8(ascii: "\""): value = .string(try string())
            case UInt8(ascii: "t"): value = try literal("true", .bool(true))
            case UInt8(ascii: "f"): value = try literal("false", .bool(false))
            case UInt8(ascii: "n"): value = try literal("null", .null)
            case UInt8(ascii: "-"), UInt8(ascii: "0")...UInt8(ascii: "9"): value = .number(try number())
            default: throw fail("unexpected character")
            }
            // A value is complete: it goes into the container it is in, and the containers that end here close.
            while !open.isEmpty {
                let last = open.count - 1
                open[last].add(value)
                skipSpace()
                if try nextElement(of: &open[last], first: false) { break }
                value = open.removeLast().value
            }
            if open.isEmpty { return value }
        }
    }

    /// Right after the opening bracket (`first`) or after an element: steps over the separator and
    /// returns true when another element follows (in an object, with its name and `:` read), or over
    /// the closing bracket and returns false. The first of members with the same name is kept: the
    /// value of a later one is stepped over.
    private mutating func nextElement(of container: inout Container, first: Bool) throws(Failure) -> Bool {
        var first = first
        while true {
            if try closes(container.closing, first: first, expected: container.isObject ? "expected , or }" : "expected , or ]") { return false }
            guard container.isObject else { return true }
            guard at < bytes.count, bytes[at] == UInt8(ascii: "\"") else { throw fail("expected a member name") }
            let name = try string()
            skipSpace()
            guard at < bytes.count, bytes[at] == UInt8(ascii: ":") else { throw fail("expected :") }
            at += 1
            skipSpace()
            if container.members[name] == nil {
                container.name = name
                return true
            }
            try skip()
            skipSpace()
            first = false
        }
    }

    /// Steps over what follows an element: the closing bracket, or a comma and the closing bracket
    /// after it (one comma after the last element is allowed), and returns true; or a comma before
    /// another element, and returns false. Right after the opening bracket (`first`) there is no
    /// comma: only the closing bracket or an element. `expected` is the error for anything else.
    private mutating func closes(_ closing: UInt8, first: Bool, expected: String) throws(Failure) -> Bool {
        if !first {
            guard at < bytes.count else { throw fail("unexpected end of text") }
            if bytes[at] != closing {
                guard bytes[at] == UInt8(ascii: ",") else { throw fail(expected) }
                at += 1
                skipSpace()
            }
        }
        guard at < bytes.count, bytes[at] == closing else { return false }
        at += 1
        depth -= 1
        return true
    }

    private mutating func literal(_ word: StaticString, _ value: JSONValue) throws(Failure) -> JSONValue {
        let count = word.utf8CodeUnitCount
        guard at + count <= bytes.count else { throw fail("unexpected end of text") }
        for k in 0..<count where bytes[at + k] != word.utf8Start[k] { throw fail("unknown literal") }
        at += count
        return value
    }

    private mutating func enter() throws(Failure) {
        depth += 1
        if depth > JSONParser.maxDepth { throw fail("arrays and objects nest too deep") }
    }

    // MARK: Values no one reads

    /// Steps over a value that is not kept (a later member with a name already seen), checking
    /// what Foundation's scanner checked of it: the structure and the literals, where strings end
    /// (an escape stands for the next byte, `\u` for the next five, none of them a quote) and where numbers end (a `-`
    /// or a digit, then digits, `.`, `e`, `E`, `+` and `-`). What strings and numbers hold is not
    /// checked.
    private mutating func skip() throws(Failure) {
        // The arrays and objects open (true: an object), innermost last, as in `value()`.
        var open: [Bool] = []
        while true {
            guard at < bytes.count else { throw fail("unexpected end of text") }
            switch bytes[at] {
            case UInt8(ascii: "{"), UInt8(ascii: "["):
                let isObject = bytes[at] == UInt8(ascii: "{")
                try enter()
                at += 1
                skipSpace()
                if try skipToElement(isObject: isObject, first: true) {
                    open.append(isObject)
                    continue
                }
            case UInt8(ascii: "\""): try skipString()
            case UInt8(ascii: "t"): _ = try literal("true", .null)
            case UInt8(ascii: "f"): _ = try literal("false", .null)
            case UInt8(ascii: "n"): _ = try literal("null", .null)
            case UInt8(ascii: "-"), UInt8(ascii: "0")...UInt8(ascii: "9"): skipNumber()
            default: throw fail("unexpected character")
            }
            while let isObject = open.last {
                skipSpace()
                if try skipToElement(isObject: isObject, first: false) { break }
                open.removeLast()
            }
            if open.isEmpty { return }
        }
    }

    /// ``nextElement(of:first:)`` for a value that is not kept: with the separators of `value()`,
    /// and a member name that is only stepped over.
    private mutating func skipToElement(isObject: Bool, first: Bool) throws(Failure) -> Bool {
        if try closes(isObject ? UInt8(ascii: "}") : UInt8(ascii: "]"), first: first, expected: "expected a comma") { return false }
        guard isObject else { return true }
        guard at < bytes.count, bytes[at] == UInt8(ascii: "\"") else { throw fail("expected a member name") }
        try skipString()
        skipSpace()
        guard at < bytes.count, bytes[at] == UInt8(ascii: ":") else { throw fail("expected :") }
        at += 1
        skipSpace()
        return true
    }

    /// A `-` or a digit, then digits, `.`, `e`, `E`, `+` and `-`.
    private mutating func skipNumber() {
        at += 1
        while at < bytes.count {
            switch bytes[at] {
            case UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "."), UInt8(ascii: "e"), UInt8(ascii: "E"), UInt8(ascii: "+"), UInt8(ascii: "-"): at += 1
            default: return
            }
        }
    }

    private mutating func skipString() throws(Failure) {
        at += 1  // "
        while at < bytes.count {
            switch bytes[at] {
            case UInt8(ascii: "\""):
                at += 1
                return
            case UInt8(ascii: "\\"):
                guard at + 1 < bytes.count, bytes[at + 1] == UInt8(ascii: "u") else {
                    at += 2
                    continue
                }
                // Four bytes after `\u`, none of them a quote.
                guard at + 6 <= bytes.count else { throw fail("unterminated string") }
                if bytes[at + 2..<at + 6].contains(UInt8(ascii: "\"")) { throw fail("short \\u escape") }
                at += 6
            default:
                at += 1
            }
        }
        throw fail("unterminated string")
    }

    // MARK: Strings

    /// Reads a string starting at its opening quote.
    private mutating func string() throws(Failure) -> String {
        at += 1  // "
        let start = at
        // Plain text up to the closing quote, the usual case, becomes the string as it is.
        while at < bytes.count {
            let byte = bytes[at]
            if byte == UInt8(ascii: "\"") {
                let text = String(decoding: UnsafeBufferPointer(rebasing: bytes[start..<at]), as: UTF8.self)
                at += 1
                return text
            }
            if byte == UInt8(ascii: "\\") { break }
            if byte < 0x20 { throw fail("control character in a string") }
            if byte < 0x80 { at += 1 } else { try skipUTF8Sequence() }
        }
        guard at < bytes.count else { throw fail("unterminated string") }
        // Escapes: the plain text so far, then the rest byte by byte.
        scratch.removeAll(keepingCapacity: true)
        scratch.append(contentsOf: UnsafeBufferPointer(rebasing: bytes[start..<at]))
        while at < bytes.count {
            let byte = bytes[at]
            switch byte {
            case UInt8(ascii: "\""):
                at += 1
                return String(decoding: scratch, as: UTF8.self)
            case UInt8(ascii: "\\"):
                try escape()
            case ..<0x20:
                throw fail("control character in a string")
            case ..<0x80:
                scratch.append(byte)
                at += 1
            default:
                let first = at
                try skipUTF8Sequence()
                scratch.append(contentsOf: UnsafeBufferPointer(rebasing: bytes[first..<at]))
            }
        }
        throw fail("unterminated string")
    }

    /// Checks one multi-byte UTF-8 sequence (well-formed: no overlong forms, no surrogates, nothing
    /// above U+10FFFF) and steps over it.
    private mutating func skipUTF8Sequence() throws(Failure) {
        let lead = bytes[at]
        let length: Int
        var low: UInt8 = 0x80
        var high: UInt8 = 0xBF
        switch lead {
        case 0xC2...0xDF: length = 2
        case 0xE0: (length, low) = (3, 0xA0)
        case 0xE1...0xEC, 0xEE...0xEF: length = 3
        case 0xED: (length, high) = (3, 0x9F)
        case 0xF0: (length, low) = (4, 0x90)
        case 0xF1...0xF3: length = 4
        case 0xF4: (length, high) = (4, 0x8F)
        default: throw fail("invalid UTF-8")
        }
        guard at + length <= bytes.count else { throw fail("invalid UTF-8") }
        let second = bytes[at + 1]
        guard second >= low, second <= high else { throw fail("invalid UTF-8") }
        for k in 2..<length where bytes[at + k] & 0xC0 != 0x80 { throw fail("invalid UTF-8") }
        at += length
    }

    /// Reads one escape into `scratch`.
    private mutating func escape() throws(Failure) {
        at += 1  // backslash
        guard at < bytes.count else { throw fail("unterminated string") }
        let byte = bytes[at]
        at += 1
        switch byte {
        case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): scratch.append(byte)
        case UInt8(ascii: "b"): scratch.append(0x08)
        case UInt8(ascii: "f"): scratch.append(0x0C)
        case UInt8(ascii: "n"): scratch.append(0x0A)
        case UInt8(ascii: "r"): scratch.append(0x0D)
        case UInt8(ascii: "t"): scratch.append(0x09)
        case UInt8(ascii: "u"):
            var scalar = try hex4()
            if (0xD800...0xDBFF).contains(scalar) {
                // A high surrogate must be followed by an escaped low one.
                guard at + 1 < bytes.count, bytes[at] == UInt8(ascii: "\\"), bytes[at + 1] == UInt8(ascii: "u") else { throw fail("unpaired surrogate") }
                at += 2
                let low = try hex4()
                guard (0xDC00...0xDFFF).contains(low) else { throw fail("unpaired surrogate") }
                scalar = 0x10000 + ((scalar - 0xD800) << 10) + (low - 0xDC00)
            } else if (0xDC00...0xDFFF).contains(scalar) {
                throw fail("unpaired surrogate")
            }
            scratch.append(contentsOf: String(Unicode.Scalar(scalar)!).utf8)
        default:
            throw fail("unknown escape")
        }
    }

    private mutating func hex4() throws(Failure) -> UInt32 {
        guard at + 4 <= bytes.count else { throw fail("short \\u escape") }
        var value: UInt32 = 0
        for _ in 0..<4 {
            let byte = bytes[at]
            let digit: UInt8
            switch byte {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): digit = byte - UInt8(ascii: "0")
            case UInt8(ascii: "a")...UInt8(ascii: "f"): digit = byte - UInt8(ascii: "a") + 10
            case UInt8(ascii: "A")...UInt8(ascii: "F"): digit = byte - UInt8(ascii: "A") + 10
            default: throw fail("bad \\u escape")
            }
            value = value << 4 | UInt32(digit)
            at += 1
        }
        return value
    }

    // MARK: Numbers

    private func isDigit(_ k: Int) -> Bool {
        k < bytes.count && bytes[k] >= UInt8(ascii: "0") && bytes[k] <= UInt8(ascii: "9")
    }

    private mutating func number() throws(Failure) -> Double {
        let start = at
        let negative = bytes[at] == UInt8(ascii: "-")
        if negative { at += 1 }
        guard isDigit(at) else { throw fail("bad number") }
        // Integer part: 0, or digits that do not start with 0.
        var integer: UInt64 = 0
        var digits = 0
        var nonZero = false
        if bytes[at] == UInt8(ascii: "0") {
            at += 1
            if isDigit(at) { throw fail("leading zero in a number") }
        } else {
            while isDigit(at) {
                let digit = bytes[at] - UInt8(ascii: "0")
                if digits < 19 { integer = integer &* 10 &+ UInt64(digit) }
                digits += 1
                nonZero = true
                at += 1
            }
        }
        var simple = true
        if at < bytes.count, bytes[at] == UInt8(ascii: ".") {
            simple = false
            at += 1
            guard isDigit(at) else { throw fail("bad number") }
            while isDigit(at) {
                if bytes[at] != UInt8(ascii: "0") { nonZero = true }
                at += 1
            }
        }
        if at < bytes.count, bytes[at] == UInt8(ascii: "e") || bytes[at] == UInt8(ascii: "E") {
            simple = false
            at += 1
            if at < bytes.count, bytes[at] == UInt8(ascii: "+") || bytes[at] == UInt8(ascii: "-") { at += 1 }
            guard isDigit(at) else { throw fail("bad number") }
            while isDigit(at) { at += 1 }
        }
        // An integer of up to 15 digits is exact as a Double.
        if simple, digits <= 15 {
            let value = Double(integer)
            return negative ? -value : value
        }
        let text = String(decoding: UnsafeBufferPointer(rebasing: bytes[start..<at]), as: UTF8.self)
        guard let value = Double(text), value.isFinite else { throw fail("number out of range") }
        // A number that is not zero but rounds to zero is refused, as Foundation does.
        if value == 0, nonZero { throw fail("number out of range") }
        return value
    }
}

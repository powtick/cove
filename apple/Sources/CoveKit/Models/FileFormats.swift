import CoreFoundation
import Foundation

/// Reading data files for the file page's rendered views (design/files.md §7), the same way as the desktop's
/// `files/formats.ts`: CSV and TSV as rows, JSON as a tree.
public enum FileFormats {
    /// Shared with the desktop and the isolated HTML renderer (design/fixtures/file-kinds.json).
    public static let resourceTotalBytes = 24 * 1024 * 1024
    public static let attachmentTextBytes = 5 * 1024 * 1024

    /// Rows drawn at once; “Show more rows” adds as many again.
    public static let tablePage = 500
    /// Rows read at all: a bigger file shows its first ones and says so.
    public static let tableMaxRows = 20_000

    public struct Table: Equatable, Sendable {
        public var rows: [[String]]
        /// How many columns the widest row has.
        public var width: Int
        /// More rows than ``tableMaxRows``: only the first are here.
        public var cut: Bool
    }

    /// CSV (RFC 4180: quoted fields with `""`, line breaks inside quotes, CRLF) or TSV (a tab between fields, no
    /// quoting). A blank last line is not a row.
    public static func table(_ text: String, separator: Character) -> Table {
        var rows: [[String]] = []
        var row: [String] = []
        var field = ""
        var started = false
        var quoted = false
        var fieldStart = true
        var width = 0
        func endField() {
            row.append(field)
            field = ""
            started = true
            fieldStart = true
        }
        func endLine() {
            endField()
            rows.append(row)
            width = max(width, row.count)
            row = []
            started = false
        }
        var chars = Array(text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text)
        if chars.last == "\n" || chars.last == "\r\n" { chars.removeLast() }
        var i = 0
        while i < chars.count, rows.count <= tableMaxRows {
            let ch = chars[i]
            if quoted {
                if ch == "\"", i + 1 < chars.count, chars[i + 1] == "\"" {
                    field.append("\"")
                    i += 2
                    continue
                }
                if ch == "\"" { quoted = false } else { field.append(ch) }
                i += 1
                continue
            }
            if ch == "\"", separator == ",", fieldStart {
                quoted = true
                started = true
                fieldStart = false
            } else if ch == separator {
                endField()
            } else if ch == "\n" || ch == "\r\n" || ch == "\r" {
                endLine()
            } else {
                field.append(ch)
                started = true
                fieldStart = false
            }
            i += 1
        }
        if started { endLine() }
        let cut = rows.count > tableMaxRows
        return Table(rows: Array(rows.prefix(tableMaxRows)), width: width, cut: cut)
    }

    /// A JSON value as the tree shows it.
    public indirect enum JSONValue: Equatable, Sendable {
        case object([(key: String, value: JSONValue)])
        case array([JSONValue])
        case string(String)
        case number(String)
        case bool(Bool)
        case null

        public static func == (lhs: JSONValue, rhs: JSONValue) -> Bool {
            switch (lhs, rhs) {
            case (.object(let a), .object(let b)):
                a.count == b.count && zip(a, b).allSatisfy { $0.key == $1.key && $0.value == $1.value }
            case (.array(let a), .array(let b)): a == b
            case (.string(let a), .string(let b)): a == b
            case (.number(let a), .number(let b)): a == b
            case (.bool(let a), .bool(let b)): a == b
            case (.null, .null): true
            default: false
            }
        }
    }

    /// The tree, keys in the file's order; nil when the text isn't JSON.
    public static func json(_ text: String) -> JSONValue? {
        guard let data = text.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        else { return nil }
        return tree(value, order: KeyOrder(text))
    }

    /// Foundation's dictionaries forget key order; the order comes back from the text, key by key.
    private struct KeyOrder {
        let positions: [String: Int]
        init(_ text: String) {
            var positions: [String: Int] = [:]
            let pattern = /"((?:[^"\\]|\\.)*)"\s*:/
            for (n, match) in text.matches(of: pattern).enumerated() where positions[String(match.1)] == nil {
                positions[String(match.1)] = n
            }
            self.positions = positions
        }
        func sorted(_ keys: [String]) -> [String] {
            keys.sorted { (positions[$0] ?? .max, $0) < (positions[$1] ?? .max, $1) }
        }
    }

    private static func tree(_ value: Any, order: KeyOrder) -> JSONValue {
        switch value {
        case let object as [String: Any]:
            .object(order.sorted(Array(object.keys)).map { ($0, tree(object[$0] as Any, order: order)) })
        case let array as [Any]: .array(array.map { tree($0, order: order) })
        case let string as String: .string(string)
        case let number as NSNumber:
            CFGetTypeID(number) == CFBooleanGetTypeID() ? .bool(number.boolValue) : .number(number.stringValue)
        default: .null
        }
    }
}

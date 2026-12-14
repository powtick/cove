import AgentBridgeKit
import Foundation
import Testing

/// Files of the repository this package lives in.
enum Repository {
    /// The repository root: five levels above this file (`Tests/AgentBridgeKitTests/…`).
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { url.deleteLastPathComponent() }
        return url
    }()

    /// The contents of a file, by path from the root.
    static func data(_ path: String) throws -> Data {
        try Data(contentsOf: root.appendingPathComponent(path))
    }

    /// A JSON file, by path from the root.
    static func json(_ path: String) throws -> JSONValue {
        try JSONValue(parsing: data(path))
    }

    /// The names of the files in a directory with an extension, sorted.
    static func files(in directory: String, withExtension ext: String) -> [String] {
        let url = root.appendingPathComponent(directory)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []
        return names.filter { $0.hasSuffix(".\(ext)") }.sorted()
    }
}

/// Decodes `data` as `T` and returns the JSON form of the result.
/// Decoding through ``JSONValue`` (as the client engine does) must give the same.
@Sendable func roundTrip<T: Codable>(_ type: T.Type, _ data: Data) throws -> JSONValue {
    let viaText = Result { try JSONValue(encoding: JSONDecoder().decode(T.self, from: data)) }
    let viaTree = Result { try JSONValue(encoding: JSONValue(parsing: data).decode(as: T.self)) }
    switch (viaText, viaTree) {
    case (.success(let a), .success(let b)) where a == b: break
    case (.failure, .failure): break
    default: Issue.record("\(T.self): JSONDecoder gave \(viaText), decoding a parsed JSONValue gave \(viaTree)")
    }
    return try viaText.get()
}

/// Decodes a JSON literal written in a test.
func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
}

/// The JSON form of an encodable value.
func json<T: Encodable>(_ value: T) throws -> JSONValue {
    try JSONValue(encoding: value)
}

/// The JSON form of a JSON literal written in a test.
func json(_ text: String) throws -> JSONValue {
    try JSONValue(parsing: Data(text.utf8))
}

extension Data {
    /// Bytes from hex digits; whitespace is ignored.
    init(hex: String) {
        let digits = hex.filter { !$0.isWhitespace }
        var bytes: [UInt8] = []
        var index = digits.startIndex
        while index < digits.endIndex, let next = digits.index(index, offsetBy: 2, limitedBy: digits.endIndex) {
            bytes.append(UInt8(digits[index..<next], radix: 16) ?? 0)
            index = next
        }
        self.init(bytes)
    }

    /// Lowercase hex digits.
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

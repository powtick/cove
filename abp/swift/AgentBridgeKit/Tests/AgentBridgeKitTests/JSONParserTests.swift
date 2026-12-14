import AgentBridgeKit
import Foundation
import Testing

/// `JSONValue(parsing:)` reads JSON in one pass and `decode(as:)` decodes from the parsed value;
/// both give what Foundation's `JSONDecoder` gave, which is what they used before: the same
/// values (numbers to the bit, so `-0` stays `-0`), and an error for the same texts.
@Suite struct JSONParserTests {
    /// The same JSON, numbers compared bit for bit.
    static func identical(_ a: JSONValue, _ b: JSONValue) -> Bool {
        switch (a, b) {
        case (.null, .null): return true
        case (.bool(let x), .bool(let y)): return x == y
        case (.number(let x), .number(let y)): return x.bitPattern == y.bitPattern
        case (.string(let x), .string(let y)): return Array(x.unicodeScalars) == Array(y.unicodeScalars)
        case (.array(let x), .array(let y)): return x.count == y.count && zip(x, y).allSatisfy { identical($0, $1) }
        case (.object(let x), .object(let y)): return x.count == y.count && x.allSatisfy { key, value in y[key].map { identical(value, $0) } ?? false }
        default: return false
        }
    }

    /// Checks the parser against `JSONDecoder` on one text.
    static func agrees(_ data: Data, _ comment: Comment? = nil) {
        let parsed = try? JSONValue(parsing: data)
        let foundation = try? JSONDecoder().decode(JSONValue.self, from: data)
        switch (parsed, foundation) {
        case (nil, nil): break
        case (let a?, let b?): #expect(identical(a, b), "\(String(decoding: data, as: UTF8.self).debugDescription): \(a) != \(b)")
        default:
            Issue.record(
                "\(String(decoding: data.prefix(200), as: UTF8.self).debugDescription): the parser gave \(parsed.map { "\($0)" } ?? "an error"), JSONDecoder \(foundation.map { "\($0)" } ?? "an error") \(comment.map { "(\($0))" } ?? "")"
            )
        }
    }

    static let edgeCases: [String] =
        [
            // Strings: escapes, surrogates, control characters, invalid escapes.
            #""\ud800""#, #""\udc00""#, #""\ud800A""#, #""😀""#, #""😀""#, #""\ud800\ud800""#, #""a\ud800""#, #""\uDC00\uD800""#,
            #""􏿿""#, #""𐀀""#, #""😀é中""#, "\"a\tb\"", "\"a\u{1f}b\"", "\"a\u{7f}b\"", #""\x""#, #""\u12""#, #""\u12g4""#,
            #""\/\b\f\n\r\t\"\\""#, #""\u0000""#, #""abc"#, #"""#, #""\"#,
            // Numbers.
            "-0", "0", "01", "1.", ".5", "1e5", "1E+5", "1e-5", "-", "+1", "1e400", "-1e400", "1e-400", "123456789012345678901234567890",
            "9007199254740993", "0.1", "-0.0", "1.0", "1e", "1e+", "00", "-01", "2.5E-3", "1e-310", "1e-320", "2e-324", "3e-324", "1e-323",
            "4.9e-324", "2.4703282292062327e-324", "2.4703282292062328e-324", "0e-500", "0.0e400", "-0e400", "1e308", "1.8e308",
            "1.7976931348623158e308", "1.7976931348623159e308", "1" + String(repeating: "0", count: 400), "0." + String(repeating: "0", count: 400) + "1",
            "1e0000000000000000005", "1e-0000000000000000005", "123e-2", "1E400", "100000000000000000000000000000000000000e-30", "0.1e1",
            "-1.5E+2", "1e+0", "1e-0", "[-0]", "999999999999999", "9999999999999999", "-999999999999999", "18446744073709551616", "0.30000000000000004",
            // Literals and whitespace.
            "true", "false", "null", "nul", "True", "tru", "truex", "\u{a0}1", "\u{0c}1", " \t\r\n1 \t\r\n", "", "   ",
            // Structure: trailing text, trailing commas, duplicates, separators.
            "{} x", "{}}", "1 2", "[1,]", #"{"a":1,}"#, #"{"a":1,"a":2}"#, #"{"a":1,"a":{"b":2}}"#, #"{"a":{"b":1},"a":2}"#, "/* c */1", "'a'", "NaN",
            "Infinity", "-Infinity", "[NaN]", #"{"a" : [ 1 , 2 ] }"#, "[]", "{}", "[[]]", #"{"":1}"#, "{1:2}", #"{"a"}"#, #"{"a":}"#, "[1 2]",
            #"{"a":1 "b":2}"#, "[,]", "[,1]", "{,}", "[1,,2]", #"{"a":1,,"b":2}"#, "[1 ,]", "[1,\n]", #"{"a":1, }"#, "[1,] ", "[[1,],]",
            #"{"a":[1,],}"#, "[1,", #"{"a":1,"#, "[ ]", "{ }", #"{"a" :1}"#, "[\"a\",]", "[true,]", "[null,]", "[{},]", "1,", "[1]]", "[", "{",
            #"{"A\u0000b":1}"#, #"{"a":1}"#, "\u{FEFF}{}",
        ]
        + [
            // The value of a later member with the same name is not read: only its structure counts.
            "1-2", "--1", "-a", "1x", "1e5e5", "01", "1e400", "1e-400", "-", "1.", ".5", "+1", "tru", "nulll", #""\x""#, #""\u12""#,
            #""\u12g4""#, #""\ud800""#, "\"a\u{1}b\"", "[1,]", "[,]", "[1,,2]", #"{"x":1,}"#, "{,}", #"{"x"}"#, "{1:2}", "[1 2]", "NaN",
            #""\"""#, #""\""#, #""\u1"23""#, #""\u12\\""#, #""\u123\"x""#, #""\u\"abc""#, #""\u""""#, #""\u12""#, #""\u123""#, #""\u""#,
            #""\u12"x""#, #""\uzzzz""#, #""\u12" ""#, #"["\ud800"]"#, #"{"\ud800":1}"#, #"{"x":1,"x":"\ud800"}"#, "'a'", " [ 1 , 2 ] ",
        ].flatMap { [#"{"a":1,"a":\#($0)}"#, #"{"a":1,"a":\#($0),"b":2}"#] }

    @Test func edgeCasesAsFoundationHadThem() {
        for text in JSONParserTests.edgeCases { JSONParserTests.agrees(Data(text.utf8)) }
        // Bytes that are not UTF-8, a byte order mark, UTF-16 text.
        for bytes: [UInt8] in [
            [0x22, 0xC3, 0x28, 0x22], [0x22, 0xED, 0xA0, 0x80, 0x22], [0x22, 0xC0, 0xAF, 0x22], [0x22, 0xF4, 0x90, 0x80, 0x80, 0x22], [0x22, 0xE2, 0x82, 0x22],
            [0xFF], [0xEF, 0xBB, 0xBF, 0x31],
        ] {
            JSONParserTests.agrees(Data(bytes))
        }
        JSONParserTests.agrees("[1]".data(using: .utf16BigEndian)!)
        JSONParserTests.agrees("[1]".data(using: .utf16LittleEndian)!)
        JSONParserTests.agrees("[1]".data(using: .utf16)!)
        for bytes: [UInt8] in [[0xFF], [0xC3, 0x28], [0xED, 0xA0, 0x80], [0x5C, 0xFF]] {
            JSONParserTests.agrees(Data(#"{"a":1,"a":""#.utf8) + Data(bytes) + Data(#""}"#.utf8))
            JSONParserTests.agrees(Data(#"{"a":1,""#.utf8) + Data(bytes) + Data(#"":2}"#.utf8))
        }
    }

    @Test func nestingStopsAt512() {
        for depth in [511, 512, 513, 100_000] {
            let arrays = String(repeating: "[", count: depth) + String(repeating: "]", count: depth)
            let objects = String(repeating: #"{"a":"#, count: depth) + "1" + String(repeating: "}", count: depth)
            #expect(((try? JSONValue(parsing: Data(arrays.utf8))) != nil) == (depth <= 512), "arrays \(depth) deep")
            #expect(((try? JSONValue(parsing: Data(objects.utf8))) != nil) == (depth <= 512), "objects \(depth) deep")
        }
        JSONParserTests.agrees(Data((String(repeating: "[", count: 513) + String(repeating: "]", count: 513)).utf8))
    }

    @Test func theRepositorysJSONAsFoundationHadIt() throws {
        var files = Repository.files(in: "spec/client-cases", withExtension: "json").map { "spec/client-cases/\($0)" }
        files.append("swift/AgentBridgeKit/Tests/Samples/schema-samples.json")
        for agent in ["claude-code", "codex", "agy"] {
            let versions = (try? FileManager.default.contentsOfDirectory(atPath: Repository.root.appendingPathComponent("fixtures/\(agent)").path)) ?? []
            for version in versions.sorted() {
                for scenario in ["prompt-and-answer", "tool-call", "external-session"] {
                    for name in ["expected.state.json", "meta.json"] {
                        let path = "fixtures/\(agent)/\(version)/\(scenario)/\(name)"
                        if FileManager.default.fileExists(atPath: Repository.root.appendingPathComponent(path).path) { files.append(path) }
                    }
                }
            }
        }
        #expect(files.count > 30)
        for file in files { JSONParserTests.agrees(try Repository.data(file), "\(file)") }
    }

    @Test func randomTextAsFoundationHadIt() {
        var seed: UInt64 = 11
        func random(_ n: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((seed >> 33) % UInt64(n))
        }
        func space() -> String { ["", "", "", " ", "\n", "\t ", "\r\n"][random(7)] }
        let numbers = [
            "0", "-0", "1", "-17", "3.25", "1e3", "-2.5E-4", "1e400", "1e-400", "007", "1.", ".5", "9007199254740993", "1e-320", "123456789012345678",
        ]
        func string() -> String {
            var out = "\""
            for _ in 0..<random(8) {
                switch random(14) {
                case 0: out += "\\n"
                case 1: out += "\\\""
                case 2: out += "\\\\"
                case 3: out += "\\/"
                case 4: out += String(format: "\\u%04x", random(0xD800))
                case 5: out += "\\ud83d\\ude00"
                case 6: out += ["\\ud800", "\\udc00", "\\uD834\\uDD1E", "\\u00e9"][random(4)]
                case 7: out += ["é", "中", "😀", "\u{7f}"][random(4)]
                case 8: out += random(10) == 0 ? "\u{1}" : "x"
                default: out += String(UnicodeScalar(UInt8(0x61 + random(26))))
                }
            }
            return out + "\""
        }
        func value(_ depth: Int) -> String {
            switch random(depth > 3 ? 5 : 8) {
            case 0: return ["null", "true", "false"][random(3)]
            case 1, 2:
                return random(3) == 0 ? numbers[random(numbers.count)] : String(Double(random(2_000_000) - 1_000_000) / Double([1, 10, 1000, 7][random(4)]))
            case 3, 4: return string()
            case 5:
                let elements = (0..<random(4)).map { _ in space() + value(depth + 1) + space() }
                return "[" + elements.joined(separator: ",") + (elements.isEmpty || random(8) > 0 ? "" : ",") + "]"
            default:
                let members = (0..<random(4)).map { _ in space() + (random(4) == 0 ? "\"k\"" : string()) + space() + ":" + space() + value(depth + 1) }
                return "{" + members.joined(separator: ",") + (members.isEmpty || random(8) > 0 ? "" : ",") + "}"
            }
        }
        for _ in 0..<3000 {
            var bytes = Array((space() + value(0) + space()).utf8)
            // Some texts are broken: a byte dropped, one put in, or the end cut off.
            switch random(10) {
            case 0 where !bytes.isEmpty: bytes.remove(at: random(bytes.count))
            case 1: bytes.insert([0x2C, 0x5D, 0x7D, 0x22, 0x5C, 0x30, 0x2D, 0x65, 0x2E, 0x20, 0x01, 0xFF, 0xC3][random(13)], at: random(bytes.count + 1))
            case 2 where !bytes.isEmpty: bytes.removeLast(1 + random(bytes.count))
            default: break
            }
            JSONParserTests.agrees(Data(bytes))
        }
    }

    @Test func typedValuesDecodeAsFromTheirText() throws {
        struct Numbers: Codable, Equatable {
            var int: Int?
            var double: Double?
            var small: UInt8?
            var float: Float?
            var big: Int64?
            var decimal: Decimal?
            var data: Data?
            var url: URL?
            var text: String?
            var flag: Bool?
            var list: [Int]?
            var any: JSONValue?
        }
        let texts = [
            #"{"int":1}"#, #"{"int":1.0}"#, #"{"int":1.5}"#, #"{"int":1e2}"#, #"{"int":9007199254740993}"#, #"{"int":1e20}"#, #"{"int":-0}"#,
            #"{"int":true}"#, #"{"int":"1"}"#, #"{"int":null}"#, #"{"int":4611686018427387904}"#, #"{"int":9223372036854775807}"#,
            #"{"big":-9007199254740991}"#, #"{"big":-9007199254740993}"#, #"{"double":-0.0}"#, #"{"double":5e-324}"#, #"{"double":0.1}"#,
            #"{"double":1.7976931348623157e308}"#, #"{"double":true}"#, #"{"small":255}"#, #"{"small":256}"#, #"{"small":-1}"#, #"{"small":-0}"#,
            #"{"float":1e39}"#, #"{"float":0.1}"#, #"{"float":16777217}"#, #"{"decimal":0.1}"#, #"{"decimal":12345678901234567890}"#,
            #"{"data":"aGk="}"#, #"{"data":"%%"}"#, #"{"data":1}"#, #"{"url":"https://example.com/a?b"}"#, #"{"url":""}"#, #"{"url":1}"#,
            #"{"text":1}"#, #"{"flag":1}"#, #"{"flag":"true"}"#, #"{"list":[1,2.0,-0]}"#, #"{"list":[1,null]}"#, #"{"list":{}}"#,
            #"{"any":{"x":[1,"a",null,-0]}}"#, #"{"any":null}"#, #"{"unknown":1}"#, "[]", "null", "1",
        ]
        for text in texts {
            let value = try JSONValue(parsing: Data(text.utf8))
            let viaTree = Result { try value.decode(as: Numbers.self) }
            let viaText = Result { try JSONDecoder().decode(Numbers.self, from: value.serialized()) }
            switch (viaTree, viaText) {
            case (.success(let a), .success(let b)): #expect(a == b, "\(text)")
            case (.failure, .failure): break
            default: Issue.record("\(text): from the value \(viaTree), from its text \(viaText)")
            }
        }
    }
}

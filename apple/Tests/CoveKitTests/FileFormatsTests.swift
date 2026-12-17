import CoveKit
import Testing

@Suite struct FileFormatsTests {
    @Test func csvKeepsQuotedCommasQuotesAndLineBreaks() {
        let text =
            "channel,orders,note\r\nSearch,412,steady\nFeed,388,\"up 20%, best week\"\nReferral,224,\"line one\nline two\"\nQuote,1,\"say \"\"hi\"\"\"\n"
        let table = FileFormats.table(text, separator: ",")
        #expect(table.rows.count == 5)
        #expect(table.width == 3)
        #expect(table.rows[2] == ["Feed", "388", "up 20%, best week"])
        #expect(table.rows[3][2] == "line one\nline two")
        #expect(table.rows[4][2] == "say \"hi\"")
        #expect(!table.cut)
    }

    @Test func tsvHasNoQuotingAndRaggedRowsWidenTheTable() {
        let table = FileFormats.table("a\tb\n\"x\"\ty\tz", separator: "\t")
        #expect(table.rows == [["a", "b"], ["\"x\"", "y", "z"]])
        #expect(table.width == 3)
    }

    @Test func aLongFileIsCutAtTheRowLimit() {
        let text = (0...FileFormats.tableMaxRows + 5).map(String.init).joined(separator: "\n")
        let table = FileFormats.table(text, separator: ",")
        #expect(table.rows.count == FileFormats.tableMaxRows)
        #expect(table.cut)
    }

    @Test func jsonKeepsBooleansDistinctFromNumbersAndLeavesJSON5InSource() {
        #expect(
            FileFormats.json("[false,0,true,1]") == .array([.bool(false), .number("0"), .bool(true), .number("1")]))
        #expect(FileFormats.json("true") == .bool(true))
        #expect(FileFormats.json("1") == .number("1"))
        #expect(FileFormats.json("{key: 'value'}") == nil)
        #expect(FileKind.of("config.json5").view == .text)
    }

    @Test func jsonKeepsKeyOrderAndTypes() throws {
        let value = try #require(
            FileFormats.json(#"{"name": "harbor", "version": 2, "private": true, "tags": ["a", null]}"#))
        #expect(
            value
                == .object([
                    ("name", .string("harbor")), ("version", .number("2")), ("private", .bool(true)),
                    ("tags", .array([.string("a"), .null])),
                ]))
        #expect(FileFormats.json("{nope") == nil)
    }
}

@Suite struct AttachmentFilesTests {
    private func file(_ id: String, ref: String?, name: String, image: Bool = false) -> TimelineAttachment {
        TimelineAttachment(id: id, ref: ref, name: name, mime: nil, isImage: image, sizeBytes: 3)
    }

    @Test func filesComeOnceByRefWithoutPictures() {
        let all = [
            file("1", ref: "r1", name: "a.csv"), file("2", ref: "r2", name: "shot.png", image: true),
            file("3", ref: "r1", name: "a.csv"), file("4", ref: "r3", name: "a.csv"),
            file("5", ref: nil, name: "b.txt"),
        ]
        #expect(TimelineAttachment.files(all).map(\.id) == ["1", "4", "5"])
    }
}

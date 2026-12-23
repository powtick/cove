import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@MainActor @Suite
struct SessionFileDocumentTests {
    private let link = SessionFileLink(remotePath: "/work/retry.ts")
    private let old = String(repeating: "a", count: 64)
    private let current = String(repeating: "b", count: 64)
    private let saved = String(repeating: "c", count: 64)

    private func source(_ h: MenuHarness, _ text: String, version: String, editable: Bool = true) async throws {
        try await h.server.reply(
            CoveOps.fsRead.name,
            with: FsReadResult(
                contentBase64: Data(text.utf8), totalBytes: text.utf8.count, version: version,
                binary: false, editable: editable, eof: true))
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
    }

    private func open(_ h: MenuHarness, conflict: Bool = false) async throws -> SessionFileDocument {
        let file = SessionFileDocument(session: h.detail, link: link)
        try await source(h, "one\r\ntwo", version: old)
        await file.reload()
        #expect(file.editable && file.text?.lines == ["one", "two"])
        file.edit()
        #expect(file.draft == "one\r\ntwo" && !file.dirty)
        file.draft += "\nthree"
        if conflict {
            try await h.server.reject(
                CoveOps.fsWrite.name, with: CoveErrorData(name: "file_changed", currentVersion: current))
            await file.save()
            #expect(file.conflictVersion == current && !file.canSave && file.dirty)
            await file.save()
        }
        return file
    }

    private func expectWrite(_ h: MenuHarness) async throws {
        try await h.server.reply(CoveOps.fsWrite.name, with: FsWriteResult(version: saved))
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
    }

    @Test func doneWritesTheReadVersionOnceThenShowsTheNewContent() async throws {
        let h = try await MenuHarness.connected()
        let file = try await open(h)
        await file.reload()
        #expect(file.dirty && file.draft.hasSuffix("three"))
        try await expectWrite(h)
        await file.save()
        await file.save()
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsWrite.name]?.count == 1)
        #expect(calls[CoveOps.fsWrite.name]?.first?["base_version"]?.stringValue == old)
        #expect(calls[CoveOps.fsWrite.name]?.first?["text"]?.stringValue == "one\r\ntwo\nthree")
        #expect(calls[CoveOps.fsRead.name]?.count == 1)
        #expect(!file.editing && file.text?.lines.last == "three" && file.version == saved)
        try await source(h, "watch", version: current, editable: false)
        await file.reload()
        file.edit()
        #expect(file.text?.lines == ["watch"] && !file.editing)
    }

    @Test func reloadAfterConflictKeepsEditsUntilFreshReadSucceeds() async throws {
        let h = try await MenuHarness.connected()
        let file = try await open(h, conflict: true)
        await h.server.reject(CoveOps.fsRead.name, name: "path_denied")
        await file.reload(discardingConflict: true)
        #expect(file.dirty && file.failure == .denied && file.conflictVersion == current)
        try await source(h, "disk", version: current)
        await file.reload(discardingConflict: true)
        #expect(!file.editing && file.text?.lines == ["disk"] && file.conflictVersion == nil)
        #expect(await h.server.calls[CoveOps.fsWrite.name]?.count == 1)
    }

    @Test func openFailuresSeparateMissingDeniedAndGenericErrors() async throws {
        let h = try await MenuHarness.connected()
        let cases: [(String, SessionFileDocument.Failure)] = [
            ("not_found", .missing), ("path_denied", .denied), ("internal", .open),
        ]
        for (name, expected) in cases {
            let file = SessionFileDocument(session: h.detail, link: link)
            await h.server.reject(CoveOps.fsRead.name, name: name)
            await file.reload()
            #expect(file.failure == expected && file.text == nil, "\(name)")
        }
    }

    @Test func replyLinkSuffixLookupHandlesFoundSeveralNoneAndDirectHit() async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)

        // Direct hit at session root opens without calling fs/search.
        let directLink = try #require(await h.detail.replyFile("src/retry.ts:4"))
        let directDoc = SessionFileDocument(session: h.detail, link: directLink)
        try await source(h, "direct", version: old)
        await directDoc.reload()
        #expect(directDoc.failure == nil && directDoc.link.path == "\(root)/src/retry.ts" && directDoc.link.line == 4)
        #expect(await h.server.calls[CoveOps.fsSearch.name] == nil)

        // Found: not_found at root falls back once to fs/search (limit 200, query without line/anchor) and opens unique match.
        let nestedLink = try #require(await h.detail.replyFile("event/domain/x.ts:12"))
        let nestedDoc = SessionFileDocument(session: h.detail, link: nestedLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(
            CoveOps.fsSearch.name,
            with: FsSearchResult(items: [
                .init(path: "\(root)/src/xevent/domain/x.ts", kind: .file),
                .init(path: "\(root)/src/event/domain/X.ts", kind: .file),
                .init(path: "\(root)/src/event/domain/x.ts", kind: .dir),
                .init(path: "\(root)2/src/event/domain/x.ts", kind: .file),
                .init(path: "\(root)/src/event/domain/x.ts", kind: .file),
            ]))
        try await source(h, "found", version: current)
        await nestedDoc.reload()
        #expect(nestedDoc.failure == nil)
        #expect(nestedDoc.link.path == "\(root)/src/event/domain/x.ts")
        #expect(nestedDoc.link.line == 12)
        #expect(nestedDoc.link.fallbackSuffix == nil)
        #expect(nestedDoc.text?.lines == ["found"])
        let firstSearch = try #require(await h.server.calls[CoveOps.fsSearch.name]?.first)
        #expect(firstSearch["query"]?.stringValue == "event/domain/x.ts")
        #expect(firstSearch["limit"]?.intValue == 200)

        // Heading anchor is preserved across suffix lookup.
        let anchorLink = try #require(await h.detail.replyFile("docs/guide.md#install"))
        let anchorDoc = SessionFileDocument(session: h.detail, link: anchorLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(
            CoveOps.fsSearch.name,
            with: FsSearchResult(items: [.init(path: "\(root)/packages/docs/guide.md", kind: .file)]))
        try await source(h, "# Install", version: saved)
        await anchorDoc.reload()
        #expect(anchorDoc.failure == nil)
        #expect(anchorDoc.link.path == "\(root)/packages/docs/guide.md")
        #expect(anchorDoc.link.anchor == "install")

        // Several matches -> .ambiguous (no second fs/read).
        let severalLink = try #require(await h.detail.replyFile("event/domain/dup.ts"))
        let severalDoc = SessionFileDocument(session: h.detail, link: severalLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(
            CoveOps.fsSearch.name,
            with: FsSearchResult(items: [
                .init(path: "\(root)/packages/a/event/domain/dup.ts", kind: .file),
                .init(path: "\(root)/packages/b/event/domain/dup.ts", kind: .file),
            ]))
        await severalDoc.reload()
        #expect(severalDoc.failure == .ambiguous && severalDoc.text == nil)

        // No match -> .missing.
        let noneLink = try #require(await h.detail.replyFile("event/domain/missing.ts"))
        let noneDoc = SessionFileDocument(session: h.detail, link: noneLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(CoveOps.fsSearch.name, with: FsSearchResult(items: []))
        await noneDoc.reload()
        #expect(noneDoc.failure == .missing && noneDoc.text == nil)

        // Search RPC error -> .missing.
        let errLink = try #require(await h.detail.replyFile("event/domain/err.ts"))
        let errDoc = SessionFileDocument(session: h.detail, link: errLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        await h.server.reject(CoveOps.fsSearch.name, name: "host_unreachable")
        await errDoc.reload()
        #expect(errDoc.failure == .missing && errDoc.text == nil)

        let searchCountBefore = await h.server.calls[CoveOps.fsSearch.name]?.count ?? 0
        #expect(searchCountBefore == 5)

        // Document link (with base), tool-row link, and `./` link never call fs/search.
        let docLink = try #require(await h.detail.replyFile("event/domain/x.ts", base: "\(root)/docs"))
        let toolLink = try #require(h.detail.toolFile("event/domain/x.ts", line: nil))
        let dotSlashLink = try #require(await h.detail.replyFile("./event/domain/x.ts"))
        for nonEligible in [docLink, toolLink, dotSlashLink] {
            let doc = SessionFileDocument(session: h.detail, link: nonEligible)
            await h.server.reject(CoveOps.fsRead.name, name: "not_found")
            await doc.reload()
            #expect(doc.failure == .missing)
        }
        #expect(await h.server.calls[CoveOps.fsSearch.name]?.count == searchCountBefore)
    }

    @Test func overwriteNeverReusesTheStaleVersion() async throws {
        let h = try await MenuHarness.connected()
        let file = try await open(h, conflict: true)
        try await expectWrite(h)
        await file.overwrite()
        let calls = await h.server.calls[CoveOps.fsWrite.name]
        #expect(calls?.count == 2 && calls?.last?["base_version"]?.stringValue == current)
        #expect(!file.editing && file.version == saved && file.conflictVersion == nil)
    }

    @Test func saveCopyExclusivelyCreatesTheNextAvailableSiblingAndOpensIt() async throws {
        let h = try await MenuHarness.connected()
        let file = try await open(h, conflict: true)
        await h.server.reject(CoveOps.fsWrite.name, name: "file_exists")
        try await expectWrite(h)
        await file.saveCopy(word: "copy")
        let calls = try #require(await h.server.calls[CoveOps.fsWrite.name])
        #expect(
            calls.compactMap { $0["path"]?.stringValue } == [link.path, "/work/retry copy.ts", "/work/retry copy 2.ts"])
        #expect(calls.dropFirst().allSatisfy { $0["base_version"] == .null })
        #expect(Set(calls.compactMap { $0["request_id"]?.stringValue }).count == 3)
        #expect(file.link.path == "/work/retry copy 2.ts" && !file.editing && file.version == saved)
        #expect(SessionFileDocument.copyPath("/.env", word: "copy", number: 1) == "/.env copy")
    }

    @Test func refusedOversizeOfflineAndDiscardProtectTheDraft() async throws {
        let h = try await MenuHarness.connected()
        let file = try await open(h)
        await h.server.reject(CoveOps.fsWrite.name, name: "read_only_path")
        await file.save()
        #expect(file.dirty && file.failure == .readOnly && file.draft.hasSuffix("three"))
        file.draft = String(repeating: "é", count: h.domain.constants.fsEditMaxBytes / 2 + 1)
        #expect(file.tooLarge && !file.canSave)
        await file.save()
        file.draft = "changed"
        h.domain.apply(.stateChanged(.disconnected))
        await file.save()
        #expect(file.dirty && !file.canSave)
        await file.discard()
        #expect(!file.editing && file.text?.lines.last == "two")
        #expect(await h.server.calls[CoveOps.fsWrite.name]?.count == 1)
    }

    @Test func busyUploadWithoutAdvertisedChunkSizeKeepsTheDraftForRetry() async throws {
        let h = try await MenuHarness.connected()
        var hello = try #require(h.domain.hello)
        hello.constants.fsChunkBytes = nil
        h.domain.apply(.connected(hello))
        let file = try await open(h)
        file.draft = String(repeating: "x", count: 1024 * 1024 + 1)
        try await h.server.reject(
            CoveOps.fsWriteChunk.name, with: CoveErrorData(name: "rate_limited", retryAfterS: 5))
        await file.save()
        #expect(file.failure == .rateLimited && file.editing && file.dirty && file.canSave)
    }

    @Test func largeHTMLAssemblesBeforeEditingAndStagesOneSave() async throws {
        let h = try await MenuHarness.connected()
        #expect(h.domain.constants.fsEditMaxBytes == 32 * 1024 * 1024)
        let file = SessionFileDocument(session: h.detail, link: SessionFileLink(remotePath: "/work/prototype.html"))
        let chunk = try #require(h.domain.constants.fsChunkBytes)
        let html = String(repeating: "a", count: chunk - 1) + "🦦<script>run()</script>"
        let bytes = Data(html.utf8)
        for part in [bytes.prefix(chunk), bytes.dropFirst(chunk)] {
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: part, totalBytes: bytes.count,
                    version: old, binary: false, editable: true, eof: part.count < chunk))
        }
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: [], untrackedVersion: old))
        await file.reload()
        #expect(file.changes.mark(at: 1)?.kind == .added)
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: [], untrackedVersion: current))
        await file.refreshDiff()
        #expect(file.changes.diffs.isEmpty)
        #expect(file.editable && !file.hasMore && file.previewSource == html && file.readProgress == nil)
        file.edit()
        file.draft += "!"
        for offset in [chunk, bytes.count + 1] {
            try await h.server.reply(CoveOps.fsWriteChunk.name, with: FsWriteChunkResult(upload: "u", offset: offset))
        }
        try await expectWrite(h)
        await file.save()
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsRead.name]?.map { $0["offset"]?.intValue } == [0, chunk])
        #expect(calls[CoveOps.fsWriteChunk.name]?.map { $0["offset"]?.intValue } == [0, chunk])
        #expect(calls[CoveOps.fsWrite.name]?.count == 1)
        #expect(calls[CoveOps.fsWrite.name]?.first?["upload"]?.stringValue == "u")
        #expect(calls[CoveOps.fsWrite.name]?.first?["text"] == nil)
        #expect(!file.editing && file.version == saved && file.previewSource == html + "!")
    }

    @Test func lowerNodeOrHubLimitStaysSourceOnlyEvenAfterEOF() async throws {
        for node in [true, false] {
            let h = try await MenuHarness.connected()
            if !node {
                var hello = try #require(h.domain.hello)
                hello.constants.fsEditMaxBytes = 3
                h.domain.apply(.connected(hello))
            }
            let file = SessionFileDocument(session: h.detail, link: link)
            for part in ["abc", "d"] {
                try await h.server.reply(
                    CoveOps.fsRead.name,
                    with: FsReadResult(
                        contentBase64: Data(part.utf8), totalBytes: 4, version: old, binary: false, editable: false,
                        fsEditMaxBytes: node ? 3 : nil, eof: part == "d"))
            }
            await file.reload()
            #expect(file.paged && file.hasMore && file.loadedBytes == 3)
            await file.readMore()
            #expect(!file.hasMore && !file.editable && file.previewSource == nil && file.text?.lines == ["abcd"])
        }
    }

    @Test func versionChangeDuringReadNeverPublishesAPartialDraft() async throws {
        let h = try await MenuHarness.connected()
        let file = SessionFileDocument(session: h.detail, link: link)
        for version in [old, current] {
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: Data([65]), totalBytes: 2,
                    version: version, binary: false, editable: true, eof: version == current))
        }
        await file.reload()
        #expect(file.failure == .open && !file.editable && file.text == nil && file.readProgress == nil)
    }

    @Test func linkedLineStopsAfterTenPagesAndScrollingCanContinue() async throws {
        let h = try await MenuHarness.connected()
        let target = try #require(SessionFileLink(link: "/work/huge.log#L1000000", root: "/work"))
        let file = SessionFileDocument(session: h.detail, link: target)
        let page = FsReadResult(
            contentBase64: Data("row\n".utf8), totalBytes: h.domain.constants.fsEditMaxBytes + 1, version: old,
            binary: false, editable: false, eof: false)
        for _ in 0..<11 { try await h.server.reply(CoveOps.fsRead.name, with: page) }
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))

        await file.reload()
        #expect(await h.server.calls[CoveOps.fsRead.name]?.count == 10)
        #expect(file.hasMore && file.failure == nil)
        await file.readMore()
        #expect(await h.server.calls[CoveOps.fsRead.name]?.count == 11)
        #expect(file.loadedBytes == 11 * page.contentBase64.count)
    }

    @Test func linkedLineStopsOnTheFirstPageContainingTheTarget() async throws {
        let h = try await MenuHarness.connected()
        let target = try #require(SessionFileLink(link: "/work/log.txt#L3", root: "/work"))
        let file = SessionFileDocument(session: h.detail, link: target)
        for part in ["one\ntwo", "\nthree"] {
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: Data(part.utf8), totalBytes: h.domain.constants.fsEditMaxBytes + 1, version: old,
                    binary: false,
                    editable: false, eof: false))
        }
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
        await file.reload()
        #expect(file.text?.lines == ["one", "two", "three"])
        #expect(file.hasMore && file.failure == nil)
        #expect(await h.server.calls[CoveOps.fsRead.name]?.count == 2)
    }

    @Test func onlyReadOnlyTextCanReplaceInvalidUTF8() async throws {
        let h = try await MenuHarness.connected()
        for editable in [false, true] {
            let file = SessionFileDocument(session: h.detail, link: link)
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: Data([0x61, 0xFF]), totalBytes: 2, version: old, binary: false,
                    editable: editable, eof: true))
            if !editable { try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: [])) }
            await file.reload()
            #expect(!file.editable)
            if editable {
                #expect(file.failure == .open && file.text == nil)
            } else {
                #expect(file.failure == nil && file.text?.lines == ["a\u{FFFD}"])
            }
        }
    }

    @Test func malformedReadOnlyPagesStillJoinSplitScalarsAndCRLF() async throws {
        let h = try await MenuHarness.connected()
        let file = SessionFileDocument(session: h.detail, link: link)
        let parts: [[UInt8]] = [[0xFF, 0xF0, 0x9F], [0xA6, 0xA6, 0xFF, 13], [10, 0x62, 0xFF]]
        for (i, part) in parts.enumerated() {
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: Data(part), totalBytes: 10, version: old, binary: false, editable: false, eof: i == 2
                ))
        }
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
        await file.reload()
        await file.readMore()
        await file.readMore()
        #expect(file.text?.lines == ["\u{FFFD}🦦\u{FFFD}", "b\u{FFFD}"])
        #expect(!file.editable && !file.hasMore && file.failure == nil)
    }

    @Test func byteRangesReassembleSplitUTF8AndCRLFWithoutAnHttpDownload() async throws {
        let h = try await MenuHarness.connected()
        let file = SessionFileDocument(session: h.detail, link: link)
        let bytes = Data("a\r\n🦦b\n".utf8)
        let parts = [bytes.prefix(2), bytes[2..<5], bytes.dropFirst(5)]
        for (i, part) in parts.enumerated() {
            try await h.server.reply(
                CoveOps.fsRead.name,
                with: FsReadResult(
                    contentBase64: part, totalBytes: bytes.count, version: old, binary: false, editable: false,
                    eof: i == 2))
        }
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
        await file.reload()
        #expect(!file.hasMore && !file.editable && file.previewSource == "a\r\n🦦b\n")
        #expect(!file.hasMore && file.text?.lines == ["a", "🦦b", ""])
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsRead.name]?.compactMap { $0["offset"] } == [.number(0), .number(2), .number(5)])
        #expect(calls[CoveOps.fsDownload.name] == nil)
    }

    @Test func binaryDoesNotStartAReadOrDownloadUntilPreviewOrShare() async throws {
        let h = try await MenuHarness.connected()
        let file = SessionFileDocument(session: h.detail, link: link)
        try await h.server.reply(
            CoveOps.fsRead.name,
            with: FsReadResult(
                contentBase64: Data(), totalBytes: 555, version: old, binary: true, editable: false, eof: true))
        await file.reload()
        let calls = await h.server.calls
        #expect(file.binarySize == 555 && !file.editable && file.text == nil)
        #expect(calls[CoveOps.fsGitDiff.name] == nil && calls[CoveOps.fsDownload.name] == nil)
    }

    @Test func aDocumentReadsPicturesAndStylesBesideItOnlyInsideTheSessionFolder() async throws {
        let h = try await MenuHarness.connected(httpTransport: MockUploadHTTPTransport())
        let base = try #require(h.detail.fileRoot) + "/docs"
        let issued = { (mime: String, size: Int) in
            try await h.server.reply(
                CoveOps.fsDownload.name,
                with: FsDownloadResult(
                    download: "handle", size: size, mime: mime, expiresAt: Timestamp(rawValue: "2026-01-01T00:00:00Z")))
        }
        try await issued("image/png", 1)
        #expect(
            await h.detail.relatedFile("../img/a%20b.png?v=2", base: base, as: .picture) == "data:image/png;base64,Kg=="
        )
        try await issued("text/css", 1)
        #expect(await h.detail.relatedFile("style.css", base: base, as: .text) == "*")
        try await issued("text/html", 1)
        #expect(await h.detail.relatedFile("page.html", base: base, as: .picture) == nil)
        try await issued("image/png", SessionDetailModel.relatedMaxBytes + 1)
        #expect(await h.detail.relatedFile("huge.png", base: base, as: .picture) == nil)
        let asked = await h.server.calls[CoveOps.fsDownload.name]?.count
        for outside in [
            "../../../etc/passwd", "https://example.org/a.png", "//host/a.png", "~/a.png", "file:///etc/hosts",
            "%2F%2Fhost/a", "%2e%2e/%2e%2e/x", "",
        ] {
            #expect(await h.detail.relatedFile(outside, base: base, as: .picture) == nil)
        }
        #expect(await h.server.calls[CoveOps.fsDownload.name]?.count == asked)
    }

    @Test func textHandOffUsesACompleteSavedCopy() async throws {
        let h = try await MenuHarness.connected(httpTransport: MockUploadHTTPTransport())
        let doc = SessionFileDocument(session: h.detail, link: SessionFileLink(remotePath: "/report.md"))
        try await source(h, "*", version: old)
        await doc.reload()
        try await h.server.reply(
            CoveOps.fsDownload.name,
            with: FsDownloadResult(
                download: "handle", size: 1, mime: "text/markdown",
                expiresAt: Timestamp(rawValue: "2026-01-01T00:00:00Z")))
        let copy = try #require(await doc.download())
        #expect(copy.url.lastPathComponent == "report.md")
        #expect(try Data(contentsOf: copy.url) == Data([42]))
        #expect(!doc.downloading && doc.preview == nil)
    }

    @Test func shareUsesTheIssuedHandleAndReusesTheTemporaryFile() async throws {
        let h = try await MenuHarness.connected(httpTransport: MockUploadHTTPTransport())
        let file = SessionFileDocument(session: h.detail, link: SessionFileLink(remotePath: "/a.pdf"))
        try await h.server.reply(
            CoveOps.fsRead.name,
            with: FsReadResult(
                contentBase64: Data(), totalBytes: 1, version: old, binary: true, editable: false, eof: true))
        try await h.server.reply(
            CoveOps.fsDownload.name,
            with: FsDownloadResult(
                download: "handle", size: 1, mime: "application/pdf",
                expiresAt: Timestamp(rawValue: "2026-01-01T00:00:00Z")))
        await file.reload()
        let page = Task { await file.download() }
        let handOff = Task { await file.download() }
        let first = try #require(await page.value)
        let concurrent = await handOff.value
        #expect(first.url == concurrent?.url)
        let next = await file.download()
        #expect(first.url == next?.url && first.url.lastPathComponent == "a.pdf")
        #expect(try Data(contentsOf: first.url) == Data([42]))
        #expect(await h.server.calls[CoveOps.fsDownload.name]?.count == 1)
    }

    private func toolFiles(_ contents: [ToolContent]) -> [TimelineDiff] {
        let call = ItemBody.ToolCall(
            callID: "call", name: "edit", kind: .edit, title: "Edit", status: .completed, content: contents)
        let item = Item(
            id: "t", turn: "turn", pos: 1, rev: 2, actor: .init(kind: .tool),
            createdAt: .init(rawValue: "2026-01-01T00:00:00Z"), final: true, fallback: "Edit",
            body: .toolCall(call), source: .init(decoder: "mock", decoderVersion: "1", channel: "transcript"))
        let step = SessionProjector.projectToolCall(
            item: item, call: call, waiting: false, streamed: nil, sessionTitles: [:])
        return step.parts.compactMap { part in
            guard case .diff(let file) = part else { return nil }
            return file
        }
    }

    private func toolStep(kind: ToolKind, locations: [ItemBody.ToolCall.Location], contents: [ToolContent] = [])
        -> TimelineToolCall
    {
        let call = ItemBody.ToolCall(
            callID: "call", name: "tool", kind: kind, title: "Tool", status: .completed, locations: locations,
            content: contents)
        let item = Item(
            id: "t", turn: "turn", pos: 1, rev: 2, actor: .init(kind: .tool),
            createdAt: .init(rawValue: "2026-01-01T00:00:00Z"), final: true, fallback: "Tool",
            body: .toolCall(call), source: .init(decoder: "mock", decoderVersion: "1", channel: "transcript"))
        return SessionProjector.projectToolCall(
            item: item, call: call, waiting: false, streamed: nil, sessionTitles: [:])
    }

    @Test func aLinkWithoutAnExtensionIsTriedAsAFolderOnce() async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)
        let link = try #require(await h.detail.replyFile("docs/architecture"))
        let page = SessionFileDocument(session: h.detail, link: link)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(
            CoveOps.fsList.name,
            with: FsListResult(items: [
                .init(
                    name: "a.md", path: root + "/docs/architecture/a.md", kind: .file,
                    mtime: .init(rawValue: "2026-01-01T00:00:00Z"))
            ]))
        await page.reload()
        #expect(page.folder?.rows.map(\.name) == ["a.md"] && page.failure == nil && !page.loading)

        // None either: looked up by its ending as before, then missing.
        let gone = SessionFileDocument(session: h.detail, link: link)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        await h.server.reject(CoveOps.fsList.name, name: "not_found")
        try await h.server.reply(CoveOps.fsSearch.name, with: FsSearchResult(items: []))
        await gone.reload()
        #expect(gone.folder == nil && gone.failure == .missing)

        let locked = SessionFileDocument(session: h.detail, link: link)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        await h.server.reject(CoveOps.fsList.name, name: "path_denied")
        await locked.reload()
        #expect(locked.folder == nil && locked.failure == .denied)

        // A name with an extension, and a tool row's path, are only ever that file.
        for link in [
            try #require(await h.detail.replyFile("./docs/a.md")), SessionFileLink(remotePath: root + "/docs"),
        ] {
            let page = SessionFileDocument(session: h.detail, link: link)
            await h.server.reject(CoveOps.fsRead.name, name: "not_found")
            await page.reload()
            #expect(page.folder == nil && page.failure == .missing)
        }
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsList.name]?.count == 3 && calls[CoveOps.fsSearch.name]?.count == 1)
    }

    @Test func readsAndWritesLinkTheirFileUnlessTheirDiffAlreadyDoes() async throws {
        let read = toolStep(kind: .read, locations: [.init(path: .init(path: "src/retry.ts"), line: 12)])
        #expect(read.location == TimelineFileLocation(path: "src/retry.ts", line: 12))
        let edit = toolStep(
            kind: .edit, locations: [.init(path: .init(path: "a.swift"))],
            contents: [
                .diff(.init(path: .init(path: "a.swift"), change: .modify, oldText: .init(text: "x\n", bytes: 2)))
            ])
        #expect(edit.location == nil)
        #expect(toolStep(kind: .execute, locations: [.init(path: .init(path: "a.swift"))]).location == nil)
        let h = try await MenuHarness.connected()
        #expect(h.detail.toolFile("/etc/hosts", line: 3) == SessionFileLink(remotePath: "/etc/hosts", line: 3))
        #expect(h.detail.toolFile("", line: nil) == nil)
    }

    @Test func truncatedToolDiffLoadsItsOwnBlockWithLineNumbers() async throws {
        let h = try await MenuHarness.connected()
        let first = "--- a/two.swift\r\n+++ b/two.swift\r\n@@ -7 +8 @@\r\n---old😀\r"
        let second = "\n+++new\n\\ No newline at end of file\n"
        let bytes = (first + second).utf8.count
        let files = toolFiles([
            .text(.init(text: "edit", bytes: 4)),
            .diff(
                .init(
                    path: .init(path: "two.swift"), change: .modify,
                    patch: .init(text: "@@ -7 +8 @@\n…\n+tail", bytes: bytes, truncated: .bridge))),
            .diff(.init(path: .init(path: "gone.swift"), change: .delete, oldText: .init(text: "old\n", bytes: 4))),
            .diff(
                .init(
                    path: .init(path: "two.swift"), change: .modify,
                    oldText: .init(text: "x\n", bytes: 2), newText: .init(text: "y\n", bytes: 2))),
        ])
        #expect(files.map(\.path) == ["two.swift", "gone.swift"])
        let part = try #require(files.first)
        #expect(part.canFetch && part.isTruncated && part.lines.map(\.text) == ["@@ -7 +8 @@", "x", "y"])
        #expect(files.last?.lines.map(\.sign) == ["-"])
        try await h.server.reply(
            "item/content", with: ItemContentResult(text: first, offset: 0, totalBytes: bytes, eof: false))
        try await h.server.reply(
            "item/content",
            with: ItemContentResult(text: second, offset: first.utf8.count, totalBytes: bytes, eof: true))
        let full = try await h.detail.fullDiff(part, itemID: "t")
        #expect(full.path == "two.swift" && !full.isTruncated)
        #expect(full.lines.map(\.lineNumber) == ["", "7", "8", "", "8", "9"])
        #expect(full.lines[3].kind == .marker && full.lines[3].sign.isEmpty)
        #expect(full.lines[3].text == "\\ No newline at end of file")
        #expect(full.addedCount == 2 && full.removedCount == 2 && full.lines[1].text == "--old😀")
        let again = try await h.detail.fullDiff(full, itemID: "t")
        #expect(again == full)
        let calls = await h.server.calls["item/content"] ?? []
        #expect(calls.map { $0["field"]?.stringValue } == ["content.1", "content.1"])
        #expect(calls.map { $0["offset"]?.intValue } == [0, first.utf8.count])
    }

    @Test func newAndRemovedFilesReadTheCorrectTextAndKeepAgentCuts() async throws {
        let h = try await MenuHarness.connected()
        let body = (1...24).map { "line \($0)\n" }.joined()
        let cut = Bounded(text: "line 1\n…\n", bytes: body.utf8.count, truncated: .bridge)
        let files = toolFiles([
            .diff(.init(path: .init(path: "a"), change: .add, newText: cut)),
            .diff(.init(path: .init(path: "b"), change: .delete, oldText: cut)),
            .diff(
                .init(
                    path: .init(path: "c"), change: .modify,
                    oldText: .init(text: "short", bytes: 5, truncated: .agent), newText: cut)),
        ])
        for file in files {
            try await h.server.reply(
                "item/content",
                with: ItemContentResult(
                    text: body, offset: 0, totalBytes: body.utf8.count, eof: true))
            let full = try await h.detail.fullDiff(file, itemID: "t")
            #expect(!full.canFetch && full.lines.last?.lineNumber == "24")
            #expect(full.lines.last?.text == "line 24")
            if file.path == "a" {
                #expect(full.lines.allSatisfy { $0.kind == .context } && full.addedCount == 24)
            } else if file.path == "b" {
                #expect(full.lines.allSatisfy { $0.kind == .removed } && full.removedCount == 24)
            } else {
                #expect(full.lines.first?.text == "short" && full.isTruncated)
            }
        }
        let calls = await h.server.calls["item/content"] ?? []
        #expect(calls.map { $0["field"]?.stringValue } == ["content.0", "content.1", "content.2"])
    }

    @Test func plainNewFilePatchAndUnrecoverableFragments() {
        let patch = "--- /dev/null\n+++ b/new.swift\n@@ -0,0 +1,2 @@\n+first\n+++i\n"
        let files = toolFiles([
            .diff(
                .init(path: .init(path: "new.swift"), change: .add, patch: .init(text: patch, bytes: patch.utf8.count))),
            .diff(.init(path: .init(path: "empty.swift"), change: .delete)),
            .diff(
                .init(
                    path: .init(path: "short.swift"), change: .modify,
                    oldText: .init(text: "short", bytes: 5, truncated: .agent))),
            .diff(
                .init(
                    path: .init(path: "both.swift"), change: .modify,
                    oldText: .init(text: "head", bytes: 100, truncated: .bridge), newText: .init(text: "x", bytes: 1))),
        ])
        #expect(files.first?.lines.map(\.text) == ["first", "++i"])
        #expect(files.first?.lines.map(\.lineNumber) == ["1", "2"])
        #expect(files.first?.addedCount == 2)
        #expect(files[1].changeKind == "delete" && files[1].lines.isEmpty)
        #expect(files.suffix(2).allSatisfy { $0.isTruncated })
        #expect(files.allSatisfy { !$0.canFetch })
    }

    private func checkToolLimit(extraBytes: Int) async throws {
        let h = try await MenuHarness.connected()
        let first = "ab\n"
        let last = "ok😀"
        let limit = (first + last).utf8.count
        let bytes = limit + extraBytes
        var hello = try #require(h.domain.hello)
        #expect(hello.constants.itemContentMaxBytes == SharedConstants.defaults.itemContentMaxBytes)
        hello.constants.itemContentMaxBytes = limit
        h.domain.apply(.connected(hello))
        let file = try #require(
            toolFiles([
                .diff(
                    .init(
                        path: .init(path: "a"), change: .add,
                        newText: .init(text: "a\n…\ntail", bytes: bytes, truncated: .bridge)))
            ]).first)
        for _ in 0..<2 {
            try await h.server.reply(
                "item/content", with: ItemContentResult(text: first, offset: 0, totalBytes: bytes, eof: false))
            try await h.server.reply(
                "item/content",
                with: ItemContentResult(
                    text: last, offset: first.utf8.count, totalBytes: bytes, eof: extraBytes == 0))
        }
        let diff = try await h.detail.fullDiff(file, itemID: "t")
        #expect(diff.lines.map(\.text) == ["ab", last])
        #expect(diff.isTruncated == (extraBytes > 0))
        #expect(!diff.canFetch)
        let output = try await h.detail.fetchFullContent(itemID: "t", field: "output")
        #expect(output.text == first + last && output.totalBytes == bytes)
        #expect(output.isTruncated == (extraBytes > 0))
        let part = TimelineToolPart.command(
            id: "cmd", command: "test", exitCode: 0, durationMs: nil, lines: [], totalBytes: bytes,
            isTruncated: true, contentField: "output")
        #expect((part.withOutput(output).truncatedOutputField != nil) == (extraBytes > 0))
        let calls = await h.server.calls["item/content"] ?? []
        #expect(calls.map { $0["length"]?.intValue } == [limit, last.utf8.count, limit, last.utf8.count])
        #expect(calls.map { $0["field"]?.stringValue } == ["content.0", "content.0", "output", "output"])
    }

    @Test func atLimitWithMoreBytesKeepsThePrefixAndMarksItPartial() async throws {
        try await checkToolLimit(extraBytes: 1)
    }

    @Test func eofExactlyAtLimitIsComplete() async throws {
        try await checkToolLimit(extraBytes: 0)
    }

    @Test func limitInsideAScalarStopsOnTheLastWholeScalar() async throws {
        let h = try await MenuHarness.connected()
        var hello = try #require(h.domain.hello)
        hello.constants.itemContentMaxBytes = 3
        h.domain.apply(.connected(hello))
        try await h.server.reply(
            "item/content", with: ItemContentResult(text: "a", offset: 0, totalBytes: 5, eof: false))
        try await h.server.reply(
            "item/content", with: ItemContentResult(text: "", offset: 1, totalBytes: 5, eof: false))
        let content = try await h.detail.fetchFullContent(itemID: "t", field: "output")
        #expect(content.text == "a" && content.isTruncated)
    }

    @Test func unfinishedPageIsNotACompleteDiff() async throws {
        let h = try await MenuHarness.connected()
        try await h.server.reply(
            "item/content", with: ItemContentResult(text: "", offset: 0, totalBytes: 8, eof: false))
        await #expect(throws: ItemContentError.incompletePage) {
            try await h.detail.fetchFullContent(itemID: "t", field: "content.1")
        }
    }

    @Test func gitMarksSkipContextAndOpenNumberedHunks() {
        let changes = FileChanges(
            path: "/p",
            hunks: [
                .init(oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ["-lost"]),
                .init(oldStart: 11, oldLines: 3, newStart: 10, newLines: 4, lines: [" a", "-x", "+y", " z", "+++i"]),
                .init(oldStart: 21, oldLines: 1, newStart: 20, newLines: 0, lines: ["-z"]),
            ])
        #expect(changes.mark(at: 1)?.beforeFirst == true && changes.mark(at: 1)?.kind == .removed)
        #expect(changes.mark(at: 10) == nil && changes.mark(at: 12) == nil)
        #expect(changes.mark(at: 11)?.kind == .modified && changes.mark(at: 13)?.kind == .added)
        #expect(changes.diffs[1].lines.map(\.lineNumber) == ["10", "12", "11", "12", "13"])
        #expect(changes.mark(at: 20)?.kind == .removed)
    }
}

import CoveKit
import Foundation
import Testing

@Suite struct MarkdownOutlineTests {
    @Test func codeFencesWaitUntilCompleteAndKeepLargeBlocksPlain() {
        #expect(MarkdownOutline.highlightLanguage("Swift main.swift", code: "let a = 1", streaming: false) == "swift")
        #expect(MarkdownOutline.highlightLanguage("tsx", code: "x", streaming: false) == "typescript")
        #expect(MarkdownOutline.highlightLanguage("sh", code: "x", streaming: true) == nil)
        #expect(MarkdownOutline.highlightLanguage(nil, code: "x", streaming: false) == nil)
        #expect(
            MarkdownOutline.highlightLanguage("js", code: String(repeating: "x", count: 20000), streaming: false) == nil
        )
    }

    @Test func highlightedFilesKeepEmptyLinesAndMultilineAttributes() throws {
        let file = SessionFileText("/* one\r\n\r\ntwo */\n")
        let source = try #require(file.highlightSource)
        let link = URL(fileURLWithPath: "/work/main.swift")
        var styled = AttributedString(source)
        styled.link = link
        let lines = try #require(file.highlightedLines(styled))
        try #require(lines.map { String($0.characters) } == ["/* one", "", "two */", ""])
        #expect(lines[0].link == link)
        #expect(lines[2].link == link)
        #expect(file.highlightedLines(AttributedString("short")) == nil)
        #expect(SessionFileText(String(repeating: "x\n", count: 9000)).highlightSource == nil)
    }

    @Test func fileLinksAreTextLinksThatLeaveCodeAlone() throws {
        let link = "[see file](file:///work/a%20b.swift#L3)"
        let source = MarkdownOutline.displaySource("\(link) `\(link)`\n```\n\(link)\n```", streaming: false)
        let carried = SessionFileLink.url(carrying: "/work/a b.swift#L3")
        #expect(source == "[see file](\(carried)) `\(link)`\n```\n\(link)\n```")
        #expect(MarkdownOutline.displaySource(link, streaming: false, filesEnabled: false) == "see file")
        let url = try #require(URL(string: carried))
        #expect(SessionFileLink.carried(url) == "/work/a b.swift#L3")
        let file = try #require(SessionFileLink(link: "/work/a b.swift#L3", root: "/work"))
        #expect(file.path == "/work/a b.swift" && file.line == 3)
        #expect(SessionFileLink.carried(try #require(URL(string: "https://example.org/a"))) == nil)
    }

    @Test func pathsInRepliesKeepTheirWordsButNeverRewriteExamplesOrNestedLinks() {
        // design-lint: allow H14 a Chinese file name is the case under test, not interface text
        let name = "周报"
        let raw = "`src/retry.ts:34` [read](./lib/log.swift) `x/y` `README.md` [\(name)](<docs/\(name) 2026.md>)"
        let code = SessionFileLink.url(carrying: "src/retry.ts:34")
        let read = SessionFileLink.url(carrying: "./lib/log.swift")
        let readme = SessionFileLink.url(carrying: "README.md")
        let report = SessionFileLink.url(carrying: "docs/\(name) 2026.md")
        #expect(
            MarkdownOutline.displaySource(raw, streaming: false)
                == "[`src/retry.ts:34`](\(code)) [read](\(read)) `x/y` [`README.md`](\(readme)) [\(name)](\(report))")
        #expect(
            MarkdownOutline.displaySource(raw, streaming: false, filesEnabled: false)
                == "`src/retry.ts:34` read `x/y` `README.md` \(name)")
        for kept in [
            "[`src/test.swift`](https://example.org/)", "```\nsrc/test.swift\n```", "    `src/a.ts`",
            "`file:///Users/me/a.swift`", "`https://example.org/test.ts`", "[read](//host/src/a.ts)",
            "`console.log`", "`git add a.ts b.ts`",
        ] {
            #expect(MarkdownOutline.displaySource(kept, streaming: false) == kept)
        }
    }

    @Test func anchorLinksRequireADocumentAndAttachmentLinksHaveNoWorkspace() {
        let text = "[part](#one) [guide](guide.md)"
        let doc = MarkdownOutline.displaySource(text, streaming: false, document: true)
        #expect(doc.contains(SessionFileLink.url(carrying: "#one")))
        let chat = MarkdownOutline.displaySource(text, streaming: false)
        #expect(chat.hasPrefix("part [guide]("))
        let attachment = MarkdownOutline.displaySource(text, streaming: false, filesEnabled: false, document: true)
        #expect(attachment == "[part](\(SessionFileLink.url(carrying: "#one"))) guide")
    }

    @Test func pictureCopiesStayWithinTheDocumentBudgetAndOutOfCode() {
        let image = "![a](<../../images/my chart.png>)"
        let source = "\(image) \(image) `\(image)` ![bad](file:///private/image.png)"
        let url = "../../images/my chart.png"
        #expect(MarkdownOutline.relativePictures(source).urls == [url])
        let placed = MarkdownOutline.replacingPictures(source, with: [url: "data:image/png;base64,Kg=="], limit: 1)
        #expect(placed.skipped)
        #expect(placed.source.hasPrefix("![a](data:image/png;base64,Kg==) \(image) `\(image)`"))
        let tooMany = (0...MarkdownOutline.maxDocumentPictures).map { "![a](\($0).png)" }.joined(separator: " ")
        #expect(MarkdownOutline.relativePictures(tooMany).skipped)
    }

    @Test func documentsReadTheirOwnPicturesAndDrawThemAsData() {
        let doc =
            "![chart](../img/chart.png) ![web](https://example.org/a.png) `![x](code.png)`\n```\n![f](fence.png)\n```\n![again](../img/chart.png) ![inline](data:image/png;base64,AA==)"
        #expect(MarkdownOutline.relativePictures(doc).urls == ["../img/chart.png"])
        let drawn = MarkdownOutline.replacingPictures(doc, with: ["../img/chart.png": "data:image/png;base64,Kg=="])
            .source
        #expect(drawn.hasPrefix("![chart](data:image/png;base64,Kg==) ![web](https://example.org/a.png)"))
        #expect(
            drawn.contains("![f](fence.png)")
                && drawn.hasSuffix("![again](data:image/png;base64,Kg==) ![inline](data:image/png;base64,AA==)"))
    }

    @Test func fileLinksUseRemoteRootsWithAnOptionalLineNumber() throws {
        let src = try #require(SessionFileLink(link: "src/retry.ts:34", root: "/work"))
        #expect(src.path == "/work/src/retry.ts" && src.line == 34)
        #expect(SessionFileLink(link: "./src/main.ts", root: "/")?.path == "/src/main.ts")
        #expect(SessionFileLink(link: "/tmp/demo/x.ts", root: nil)?.path == "/tmp/demo/x.ts")
        #expect(SessionFileLink(link: "~/docs/a.md", root: "/work") == nil)
        #expect(SessionFileLink(link: "~/docs/a.md", root: "/work", home: "/user")?.path == "/user/docs/a.md")
        #expect(SessionFileLink(link: "//host/src/a.ts", root: "/work") == nil)
        #expect(SessionFileLink(link: "guide.md#install", root: "/work")?.anchor == "install")
        #expect(SessionFileLink(link: "#install", root: "/work") == nil)
        #expect(SessionFileLink(link: "../b.md", root: "/work", base: "/work/docs")?.path == "/work/b.md")
    }

    private let plan = """
        # Rollout Plan

        Summary text here.

        ## Step 1

        - Run checks

        ```sh
        # not a heading
        ```

        ### Step 1.1 ###
        Done.
        """

    @Test func headingsSkipFencedCode() {
        let toc = MarkdownOutline.tableOfContents(plan)
        #expect(toc.map(\.text) == ["Rollout Plan", "Step 1", "Step 1.1"])
        #expect(toc.map(\.level) == [1, 2, 3])
        #expect(toc.map(\.id) == ["h-1", "h-2", "h-3"])
    }

    @Test func sectionsCutAtHeadingsAndJoinBack() {
        let source = "Intro\n\n" + plan
        let sections = MarkdownOutline.sections(source)
        #expect(sections.map(\.id) == ["top", "h-1", "h-2", "h-3"])
        #expect(sections.map(\.markdown).joined(separator: "\n") == source)
        #expect(sections[2].markdown.contains("# not a heading"))
        #expect(MarkdownOutline.tableOfContents(source).map(\.id) == ["h-1", "h-2", "h-3"])
    }

    @Test func remoteImagesBecomeLinksButDataImagesAndCodeStay() {
        let source = """
            See ![chart](https://example.com/x.png?t=secret "Chart") and ![](http://a.b/c.png).
            Inline ![dot](data:image/png;base64,iVBORw0KGgo=) stays; `![code](https://x/y.png)` too.
            ```md
            ![fenced](https://x/z.png)
            ```
            """
        let shown = MarkdownOutline.displaySource(source, streaming: false)
        #expect(
            shown.contains("See [chart](https://example.com/x.png?t=secret) and [http://a.b/c.png](http://a.b/c.png)."))
        #expect(shown.contains("![dot](data:image/png;base64,iVBORw0KGgo=)"))
        #expect(shown.contains("`![code](https://x/y.png)`"))
        #expect(shown.contains("![fenced](https://x/z.png)"))
    }

    @Test func streamingClosesAnOpenFenceOnly() {
        let open = "Here:\n\n```swift\nlet x = 1"
        #expect(MarkdownOutline.displaySource(open, streaming: true) == open + "\n```")
        #expect(MarkdownOutline.displaySource(open, streaming: false) == open)
        let tilde = "~~~~\ncode\n~~~"
        #expect(MarkdownOutline.displaySource(tilde, streaming: true) == tilde + "\n~~~~")
        let closed = "```\ncode\n```\n"
        #expect(MarkdownOutline.displaySource(closed, streaming: true) == closed)
    }

    @Test func dataImagesDecodeOnlyBase64Images() {
        let png = MarkdownOutline.dataImage("data:image/png;base64,AAEC")
        #expect(png == MarkdownDataImage(mime: "image/png", data: Data([0, 1, 2])))
        #expect(MarkdownOutline.dataImage("data:text/plain;base64,AAEC") == nil)
        #expect(MarkdownOutline.dataImage("data:image/png,AAEC") == nil)
        #expect(MarkdownOutline.dataImage("https://example.com/a.png") == nil)
        #expect(MarkdownOutline.dataImage("data:image/svg+xml;base64,AAEC") == nil)
    }

    @Test func aDataImageThePhoneCannotDrawShowsItsAltText() {
        let svg = "Curve: ![memory curve](data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E) end"
        #expect(MarkdownOutline.displaySource(svg, streaming: false) == "Curve: memory curve end")
        let unnamed = "![](data:image/svg+xml;base64,AAEC)"
        #expect(MarkdownOutline.displaySource(unnamed, streaming: false) == "")
    }

    @Test func strongNextToPunctuationStillBolds() {
        // Full-width colon and corner brackets, and a Han character as the neighbouring word.
        let colon = "\u{FF1A}"
        let open = "\u{300C}"
        let close = "\u{300D}"
        let han = "\u{7EED}"
        #expect(
            MarkdownOutline.displaySource("> **Note\(colon)**\(han)", streaming: false)
                == "> **Note**\(colon)\(han)")
        #expect(
            MarkdownOutline.displaySource("\(han)**\(open)q\(close)**\(han)", streaming: false)
                == "\(han)\(open)**q**\(close)\(han)")
        // Already fine: nothing moves.
        for kept in ["**Note\(colon)** \(han)", "a**\(han)**b", "**a**", "a **b.** c", "`**Note\(colon)**\(han)`"] {
            #expect(MarkdownOutline.displaySource(kept, streaming: false) == kept)
        }
        let fenced = "```\n**Note\(colon)**\(han)\n```"
        #expect(MarkdownOutline.displaySource(fenced, streaming: false) == fenced)
    }
}

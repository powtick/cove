import Foundation
import Testing

@testable import CoveKit

/// The shared rules for file links and file kinds (design/fixtures/file-links.json, file-kinds.json): the desktop
/// checks the same cases in file-links.test.ts and file-kinds.test.ts.
@Suite struct FileRulesTests {
    private static func fixture(_ name: String) throws -> [String: Any] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("design/fixtures/\(name).json"))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private static func suite(_ platform: Device.Platform) throws -> [String: Any] {
        let links = try fixture("file-links")
        return platform == .windows ? try #require(links["windows"] as? [String: Any]) : links
    }

    @Test(arguments: [Device.Platform.linux, .windows])
    func fullPathsInPlainTextAreLinksWhereTheyStandAlone(platform: Device.Platform) throws {
        let cases = try #require(try Self.suite(platform)["text"] as? [[String: Any]])
        for c in cases {
            let text = try #require(c["text"] as? String)
            let got = FileLinks.textPaths(text, platform: platform, live: c["live"] as? Bool ?? false)
            #expect(got == c["links"] as? [String], "\(text)")
        }
    }

    // Foundation parses Markdown on Apple platforms only.
    #if canImport(Darwin)
        /// Markdown as it is drawn, each character with its style, and the file links in it.
        private static func draw(_ source: String) throws -> (text: [String], links: [String]) {
            var text: [String] = []
            var links: [String] = []
            let parsed = try AttributedString(markdown: source, options: .init(interpretedSyntax: .full))
            for run in parsed.runs {
                if let path = run.link.flatMap(SessionFileLink.carried) { links.append(path) }
                let style = run.inlinePresentationIntent?.rawValue ?? 0
                text += parsed[run.range].characters.map { "\($0) \(style)" }
            }
            return (text, links)
        }

        @Test(arguments: [Device.Platform.linux, .windows])
        func markdownLinksThePathsOfItsPlainTextOnlyAndReadsAsBefore(platform: Device.Platform) throws {
            for c in try #require(try Self.suite(platform)["markdown"] as? [[String: Any]]) {
                let source = try #require(c["source"] as? String)
                let links = try #require(c["links"] as? [String])
                let live = c["live"] as? Bool ?? false
                let linked = MarkdownPaths.linked(source, enabled: true, live: live, platform: platform)
                let drawn = try Self.draw(linked)
                #expect(drawn.links == links, "\(source)\n\(linked)")
                // A single `~` strikes nothing, and on Windows a `\` that ends a line is drawn.
                var kept = source.replacingOccurrences(of: "\r\n", with: "\n")
                    .replacing(/~+/) { $0.0 == "~" ? #"\~"# : String($0.0) }
                if platform == .windows { kept = kept.replacing("\\\n", with: #"\\\"# + "\n") }
                #expect(drawn.text == (try Self.draw(kept).text), "\(source)\n\(linked)")

                let shown = try Self.draw(MarkdownOutline.displaySource(source, streaming: live, platform: platform))
                #expect(links.allSatisfy(shown.links.contains), "\(source)")
            }
        }
    #endif

    @Test(arguments: [Device.Platform.linux, .windows])
    func aNameWithoutAnExtensionMayBeAFolder(platform: Device.Platform) throws {
        let cases = try #require(try Self.suite(platform)["mayBeFolder"] as? [String: [String]])
        for path in cases["yes"] ?? [] { #expect(FileLinks.mayBeFolder(path, platform: platform), "\(path)") }
        for path in cases["no"] ?? [] { #expect(!FileLinks.mayBeFolder(path, platform: platform), "\(path)") }
    }

    @Test func inlineCodeIsAFileOrFolderOnlyWhenItIsAPathOnItsOwn() throws {
        let code = try #require(try Self.fixture("file-links")["code"] as? [String: [String]])
        for text in code["yes"] ?? [] { #expect(FileLinks.codePath(text) == text, "\(text)") }
        for text in code["no"] ?? [] { #expect(FileLinks.codePath(text) == nil, "\(text)") }
    }

    @Test func markdownDestinationsAreFilesOrFoldersUnlessAnotherSchemeOrHost() throws {
        let hrefs = try #require(try Self.fixture("file-links")["hrefs"] as? [[Any]])
        for pair in hrefs {
            let href = pair[0] as? String ?? ""
            #expect(FileLinks.hrefPath(href) == pair[1] as? String, "\(href)")
        }
    }

    @Test func linksResolveFromTheDocumentTheSessionFolderOrTheHome() throws {
        let cases = try #require(try Self.fixture("file-links")["resolve"] as? [[String: Any]])
        for c in cases {
            let link = c["link"] as? String ?? ""
            let got = FileLinks.linkedFile(
                link, root: c["root"] as? String, home: c["home"] as? String, base: c["base"] as? String)
            if let path = c["path"] as? String {
                #expect(got?.path == path, "\(link)")
                #expect(got?.line == c["line"] as? Int ?? 0, "\(link)")
                #expect(got?.anchor == c["anchor"] as? String, "\(link)")
                #expect(got?.folder == c["folder"] as? Bool ?? false, "\(link)")
            } else {
                #expect(got == nil, "\(link)")
            }
        }
    }

    @Test func fallbackSuffixRulesMatchTheDesktop() throws {
        let paths = try #require(try Self.fixture("file-links")["suffixPaths"] as? [[String: Any]])
        for entry in paths {
            let link = try #require(entry["link"] as? String)
            let base = entry["base"] as? String
            #expect(FileLinks.suffixPath(link, base: base) == entry["path"] as? String, "\(link)")
        }
        let matches = try #require(try Self.fixture("file-links")["suffixMatches"] as? [[String: Any]])
        for entry in matches {
            let path = try #require(entry["path"] as? String)
            let rawItems = try #require(entry["items"] as? [[String: String]])
            let items = rawItems.map { FileLinks.SearchCandidate(path: $0["path"] ?? "", kind: $0["kind"] ?? "") }
            let kind = try #require(entry["kind"] as? String)
            let expected: FileLinks.SuffixMatch =
                switch kind {
                case "one": .one(try #require(entry["match"] as? String))
                case "several": .several
                default: .none
                }
            #expect(FileLinks.pickSuffixMatch(path, items: items) == expected, "\(path)")
        }
    }

    @Test func resourcesUseTheDocumentFolderOrSessionRoot() throws {
        let resources = try #require(try Self.fixture("file-links")["resources"] as? [[String: Any]])
        for entry in resources {
            let url = try #require(entry["url"] as? String)
            let got = FileLinks.linkedResource(
                url, root: entry["root"] as? String, base: entry["base"] as? String ?? "")
            #expect(got == entry["path"] as? String, "\(url)")
        }
    }

    @Test @MainActor func previewLimitsMatchTheDesktop() throws {
        let limits = try #require(try Self.fixture("file-kinds")["limits"] as? [String: Int])
        #expect(limits["resourceBytes"] == SessionDetailModel.relatedMaxBytes)
        #expect(limits["resourceTotalBytes"] == FileFormats.resourceTotalBytes)
        #expect(limits["documentPictures"] == MarkdownOutline.maxDocumentPictures)
        #expect(limits["attachmentTextBytes"] == FileFormats.attachmentTextBytes)
        #expect(limits["tablePage"] == FileFormats.tablePage)
        #expect(limits["tableMaxRows"] == FileFormats.tableMaxRows)
    }

    @Test func headingsAnchorAsOnGitHub() throws {
        let slugs = try #require(try Self.fixture("file-links")["slugs"] as? [[String]])
        var seen: [String: Int] = [:]
        for pair in slugs { #expect(FileLinks.slug(pair[0], seen: &seen) == pair[1], "\(pair[0])") }
    }

    @Test func filesOpenByWholeNameExtensionThenFirstLine() throws {
        let cases = try #require(try Self.fixture("file-kinds")["cases"] as? [[String: Any]])
        for c in cases {
            let name = c["name"] as? String ?? ""
            let kind = FileKind.of(name, first: c["first"] as? String, binary: c["binary"] as? Bool ?? false)
            #expect(kind.view.rawValue == c["view"] as? String, "\(name)")
            #expect(kind.language == c["language"] as? String, "\(name)")
            if let language = kind.language { #expect(FileKind.languageName(language) != language, "\(name)") }
        }
    }

    @Test func openNeverHandsProgramsOrScriptsToAnotherApp() throws {
        let cases = try #require(try Self.fixture("file-kinds")["open"] as? [[Any]])
        for pair in cases {
            let name = pair[0] as? String ?? ""
            #expect(FileKind.mayOpen(name) == pair[1] as? Bool, "\(name)")
        }
    }
}

import Foundation

/// One table-of-contents entry extracted from a Markdown document (a plan's headings).
public struct MarkdownHeading: Identifiable, Hashable, Sendable {
    public let id: String
    public let level: Int
    public let text: String

    public init(id: String, level: Int, text: String) {
        self.id = id
        self.level = level
        self.text = text
    }
}

/// A run of a Markdown document from one heading up to the next, so a reader can jump to a heading.
public struct MarkdownSection: Identifiable, Hashable, Sendable {
    /// The heading's id (``MarkdownHeading/id``), or `"top"` for what comes before the first heading.
    public let id: String
    public let markdown: String

    public init(id: String, markdown: String) {
        self.id = id
        self.markdown = markdown
    }
}

/// An image a reply carries inline (`data:` URL): the only images the conversation draws.
public struct MarkdownDataImage: Hashable, Sendable {
    public let mime: String
    public let data: Data

    public init(mime: String, data: Data) {
        self.mime = mime
        self.data = data
    }
}

/// What the conversation needs to know about Markdown besides drawing it (drawing is `swift-markdown-ui`,
/// `design/foundations.md` §Type “Conversation body”): the headings of a plan, a document cut at its headings, and the
/// source made safe and whole before it is drawn.
public enum MarkdownOutline {
    /// ATX headings outside fenced code, in order. Ids are stable for the same document.
    public static func tableOfContents(_ source: String) -> [MarkdownHeading] {
        var headings: [MarkdownHeading] = []
        forEachLine(source) { line, inFence in
            guard !inFence, let (level, text) = heading(line) else { return }
            headings.append(MarkdownHeading(id: "h-\(headings.count + 1)", level: level, text: text))
        }
        return headings
    }

    /// The document cut before each heading; joined back together it is the document again.
    public static func sections(_ source: String) -> [MarkdownSection] {
        var sections: [MarkdownSection] = []
        var current: [String] = []
        var currentID = "top"
        var headingCount = 0
        forEachLine(source) { line, inFence in
            if !inFence, heading(line) != nil {
                if !current.isEmpty {
                    sections.append(MarkdownSection(id: currentID, markdown: current.joined(separator: "\n")))
                }
                headingCount += 1
                currentID = "h-\(headingCount)"
                current = []
            }
            current.append(line)
        }
        if !current.isEmpty {
            sections.append(MarkdownSection(id: currentID, markdown: current.joined(separator: "\n")))
        }
        return sections
    }

    /// The source as the conversation draws it:
    /// - an image from the network becomes a link to it (its alt text, or the address): a reply is not trusted,
    ///   and loading the image would send whatever the address carries; `data:` images stay;
    /// - a `data:` image the phone can't draw (SVG, or not base64) becomes its alt text instead of a blank;
    /// - `**注意：**续导` is bold as written: CommonMark won't close `**` after punctuation when a letter follows,
    ///   which Chinese replies hit all the time, so that punctuation moves just outside the markers;
    /// - a full path in plain text becomes a link, and only `~~` strikes text through (``MarkdownPaths``);
    /// - while the reply is still streaming, a code fence it has opened but not closed yet is closed, so the
    ///   unfinished block is drawn as code and never flashes as plain text.
    public static func displaySource(
        _ source: String,
        streaming: Bool,
        filesEnabled: Bool = true,
        document: Bool = false,
        platform: Device.Platform = .linux
    ) -> String {
        var text = rewriteOutsideCode(source, filesEnabled: filesEnabled, document: document, platform: platform)
        #if canImport(Darwin)
            text = MarkdownPaths.linked(text, enabled: filesEnabled, live: streaming, platform: platform)
        #endif
        if streaming, let fence = openFence(text) {
            if !text.hasSuffix("\n") { text += "\n" }
            text += fence
        }
        return text
    }

    /// Decodes a base64 `data:` image URL in a format the phone draws; anything else is nil.
    public static func dataImage(_ url: String) -> MarkdownDataImage? {
        guard url.lowercased().hasPrefix("data:"), let comma = url.firstIndex(of: ",") else { return nil }
        let header = url[url.index(url.startIndex, offsetBy: 5)..<comma]
        let parts = header.split(separator: ";").map { $0.lowercased() }
        guard parts.contains("base64"), let mime = parts.first, drawableImageTypes.contains(mime) else { return nil }
        guard let data = Data(base64Encoded: String(url[url.index(after: comma)...]), options: .ignoreUnknownCharacters)
        else { return nil }
        return MarkdownDataImage(mime: mime, data: data)
    }

    // MARK: - Lines and fences

    private static func forEachLine(_ source: String, _ body: (String, Bool) -> Void) {
        var fence: String?
        for line in source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let marker = fenceMarker(line)
            if let open = fence {
                body(line, true)
                if let marker, marker.hasPrefix(open), line.trimmingCharacters(in: .whitespaces) == marker {
                    fence = nil
                }
            } else if let marker {
                body(line, true)
                fence = marker
            } else {
                body(line, false)
            }
        }
    }

    /// The document cut where a block of its own surely starts: after an empty line, outside code, at the margin. Joined
    /// by line ends it is the document again. One with link definitions, which any block may use, or HTML that goes on
    /// past empty lines stays whole.
    static func blocks(_ source: String) -> [String] {
        let bytes = Array(source.utf8)
        let reaches = bytes.indices.contains { at in
            guard bytes[at] == UInt8(ascii: "<") else {
                return bytes[at] == UInt8(ascii: ":") && at > 0 && bytes[at - 1] == UInt8(ascii: "]")
            }
            let tag = String(decoding: bytes[(at + 1)...].prefix(8), as: UTF8.self).lowercased()
            return ["!", "?", "pre", "script", "style", "textarea"].contains(where: tag.hasPrefix)
        }
        if reaches { return [source] }
        var blocks: [[String]] = [[]]
        var isAfterEmpty = false
        forEachLine(source) { line, inFence in
            if isAfterEmpty, let first = line.first, !first.isWhitespace { blocks.append([]) }
            blocks[blocks.count - 1].append(line)
            isAfterEmpty = !inFence && line.allSatisfy(\.isWhitespace)
        }
        return blocks.map { $0.joined(separator: "\n") }
    }

    /// The fence a document leaves open at its end (``` or ~~~, as long as it was opened), or nil.
    private static func openFence(_ source: String) -> String? {
        var open: String?
        forEachLine(source) { line, _ in
            let marker = fenceMarker(line)
            if let current = open {
                if let marker, marker.hasPrefix(current), line.trimmingCharacters(in: .whitespaces) == marker {
                    open = nil
                }
            } else if let marker {
                open = marker
            }
        }
        return open
    }

    /// The run of three or more backticks or tildes a line starts with (up to three spaces in), or nil.
    private static func fenceMarker(_ line: String) -> String? {
        let indent = line.prefix(while: { $0 == " " }).count
        guard indent <= 3 else { return nil }
        let rest = line.dropFirst(indent)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let run = rest.prefix(while: { $0 == first })
        guard run.count >= 3 else { return nil }
        if first == "`", rest.dropFirst(run.count).contains("`") { return nil }
        return String(run)
    }

    private static func heading(_ line: String) -> (Int, String)? {
        let indent = line.prefix(while: { $0 == " " }).count
        guard indent <= 3 else { return nil }
        let trimmed = line.dropFirst(indent)
        let hashes = trimmed.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(hashes) else { return nil }
        let rest = trimmed.dropFirst(hashes)
        guard rest.isEmpty || rest.first == " " || rest.first == "\t" else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        // A closing run of #s is not part of the heading.
        if let range = text.range(of: #"\s+#+$"#, options: .regularExpression) {
            text.removeSubrange(range)
        }
        guard !text.isEmpty else { return nil }
        return (hashes, text)
    }

    /// Image formats UIKit decodes.
    private static let drawableImageTypes: Set<String> = [
        "image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/heic", "image/heif", "image/bmp",
        "image/tiff",
    ]

    /// Images and emphasis, line by line, leaving fenced code alone.
    private static func rewriteOutsideCode(
        _ source: String, filesEnabled: Bool, document: Bool, platform: Device.Platform
    ) -> String {
        guard source.contains("![") || source.contains("**") || source.contains("`") || source.contains("](") else {
            return source
        }
        var out: [String] = []
        forEachLine(source) { line, inFence in
            out.append(
                inFence
                    ? line
                    : strongNextToPunctuation(
                        in: rewriteFiles(
                            in: rewriteImages(in: line), enabled: filesEnabled, document: document, platform: platform))
            )
        }
        return out.joined(separator: "\n")
    }

    // MARK: - Emphasis

    private static let strongPattern = try? NSRegularExpression(pattern: #"\*\*(?=\S)(.+?)\*\*"#)

    /// `**注意：**续` → `**注意**：续`, and `前**「引」**后` → `前「**引**」后`: punctuation that keeps a `**` from
    /// opening or closing moves outside it. Runs that already work are left as they are.
    private static func strongNextToPunctuation(in line: String) -> String {
        guard line.contains("**"), let pattern = strongPattern else { return line }
        let spans = codeSpans(in: line)
        let ns = line as NSString
        var result = ""
        var cursor = 0
        for match in pattern.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
            let range = match.range
            guard !spans.contains(where: { NSIntersectionRange($0, range).length > 0 }) else { continue }
            var inner = Substring(ns.substring(with: match.range(at: 1)))
            let before = range.location > 0 ? ns.substring(with: NSRange(location: range.location - 1, length: 1)) : ""
            let afterAt = range.location + range.length
            let after = afterAt < ns.length ? ns.substring(with: NSRange(location: afterAt, length: 1)) : ""
            var leading = Substring("")
            var trailing = Substring("")
            if isWordCharacter(after), let last = inner.last, isPunctuation(last) {
                let run = inner.reversed().prefix(while: isPunctuation).count
                trailing = inner.suffix(run)
                inner = inner.dropLast(run)
            }
            if isWordCharacter(before), let first = inner.first, isPunctuation(first) {
                let run = inner.prefix(while: isPunctuation).count
                leading = inner.prefix(run)
                inner = inner.dropFirst(run)
            }
            guard !inner.isEmpty, !(leading.isEmpty && trailing.isEmpty) else { continue }
            result += ns.substring(with: NSRange(location: cursor, length: range.location - cursor))
            result += "\(leading)**\(inner)**\(trailing)"
            cursor = afterAt
        }
        result += ns.substring(from: cursor)
        return result
    }

    private static func isPunctuation(_ character: Character) -> Bool {
        character.unicodeScalars.allSatisfy {
            CharacterSet.punctuationCharacters.contains($0) || CharacterSet.symbols.contains($0)
        }
    }

    /// Neither whitespace, punctuation nor the edge of the line.
    private static func isWordCharacter(_ text: String) -> Bool {
        guard let character = text.first else { return false }
        return !character.isWhitespace && !isPunctuation(character)
    }

    // MARK: - Images

    private static let imagePattern = try? NSRegularExpression(
        pattern: #"!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)"#)

    private static func pictureURL(_ match: NSTextCheckingResult, in line: NSString) -> String {
        let angled = match.range(at: 2)
        return line.substring(with: angled.location == NSNotFound ? match.range(at: 3) : angled)
    }

    private static let linkPattern = try? NSRegularExpression(
        pattern: #"(?<!!)\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))\s*\)"#)

    /// File links as text links (design/files.md §6): a Markdown link to a file keeps its words, an inline code span
    /// that is a path on its own keeps its code type; both link to `cove-file:` with the link as written. Without
    /// files (the device out of reach) they stay plain words. Code blocks and indented code are never touched.
    private static func rewriteFiles(
        in line: String, enabled: Bool, document: Bool, platform: Device.Platform
    ) -> String {
        guard line.contains("`") || line.contains("]("), !line.hasPrefix("    "), !line.hasPrefix("\t"),
            let pattern = linkPattern
        else { return line }
        let spans = codeSpans(in: line)
        let source = line as NSString
        let links = pattern.matches(in: line, range: NSRange(location: 0, length: source.length))
        var replacements: [(NSRange, String)] = []
        for link in links where !spans.contains(where: { NSLocationInRange(link.range.location, $0) }) {
            let angled = link.range(at: 2)
            let target = source.substring(with: angled.location != NSNotFound ? angled : link.range(at: 3))
            guard let file = FileLinks.hrefPath(target, platform: platform) else { continue }
            let title = source.substring(with: link.range(at: 1))
            let active = file.hasPrefix("#") ? document : enabled
            replacements.append((link.range, active ? "[\(title)](\(SessionFileLink.url(carrying: file)))" : title))
        }
        for span in spans where enabled && !links.contains(where: { NSIntersectionRange($0.range, span).length > 0 }) {
            let code = source.substring(with: span)
            let inner = code.trimmingCharacters(in: CharacterSet(charactersIn: "`"))
            guard let file = FileLinks.codePath(inner, platform: platform) else { continue }
            replacements.append((span, "[\(code)](\(SessionFileLink.url(carrying: file)))"))
        }
        guard !replacements.isEmpty else { return line }
        let result = NSMutableString(string: line)
        for (range, value) in replacements.sorted(by: { $0.0.location > $1.0.location }) {
            result.replaceCharacters(in: range, with: value)
        }
        return result as String
    }

    private static func rewriteImages(in line: String) -> String {
        guard line.contains("!["), let pattern = imagePattern else { return line }
        let spans = codeSpans(in: line)
        let ns = line as NSString
        var result = ""
        var cursor = 0
        for match in pattern.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
            let range = match.range
            guard !spans.contains(where: { NSIntersectionRange($0, range).length > 0 }) else { continue }
            let url = pictureURL(match, in: ns)
            let isData = url.lowercased().hasPrefix("data:")
            guard !isData || dataImage(url) == nil else { continue }
            let alt = ns.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespaces)
            result += ns.substring(with: NSRange(location: cursor, length: range.location - cursor))
            let target = url.contains(" ") ? "<\(url)>" : url
            result += isData ? alt : "[\(alt.isEmpty ? url : alt)](\(target))"
            cursor = range.location + range.length
        }
        result += ns.substring(from: cursor)
        return result
    }

    /// Ranges of inline code spans (`` `…` ``) in a line, where an image is just text.
    private static func codeSpans(in line: String) -> [NSRange] {
        guard line.contains("`") else { return [] }
        var spans: [NSRange] = []
        let units = Array(line.utf16)
        var i = 0
        while i < units.count {
            guard units[i] == 0x60 else {
                i += 1
                continue
            }
            var run = 0
            while i + run < units.count, units[i + run] == 0x60 { run += 1 }
            var j = i + run
            var closed = false
            while j < units.count {
                if units[j] == 0x60 {
                    var close = 0
                    while j + close < units.count, units[j + close] == 0x60 { close += 1 }
                    if close == run {
                        spans.append(NSRange(location: i, length: j + close - i))
                        i = j + close
                        closed = true
                        break
                    }
                    j += close
                } else {
                    j += 1
                }
            }
            if !closed { i += run }
        }
        return spans
    }
}

extension MarkdownOutline {
    /// The most pictures one document reads from beside it.
    public static let maxDocumentPictures = 24

    /// A document's pictures beside it (`![…](../img/a.png)`), outside code, each once, at most
    /// ``maxDocumentPictures``: what the file page reads from the device before drawing it.
    public static func relativePictures(
        _ source: String, platform: Device.Platform = .linux
    ) -> (urls: [String], skipped: Bool) {
        var found: [String] = []
        forEachLine(source) { line, inFence in
            guard !inFence, line.contains("!["), let pattern = imagePattern else { return }
            let spans = codeSpans(in: line)
            let ns = line as NSString
            for match in pattern.matches(in: line, range: NSRange(location: 0, length: ns.length))
            where !spans.contains(where: { NSIntersectionRange($0, match.range).length > 0 }) {
                let url = pictureURL(match, in: ns)
                if found.count > maxDocumentPictures { return }
                if FileLinks.resourcePath(url, platform: platform) != nil, !found.contains(url) {
                    found.append(url)
                }
            }
        }
        return (Array(found.prefix(maxDocumentPictures)), found.count > maxDocumentPictures)
    }

    /// The document with each picture in `data` (by its URL as written) drawn from that `data:` URL instead.
    public static func replacingPictures(
        _ source: String, with data: [String: String], limit: Int = FileFormats.resourceTotalBytes
    ) -> (source: String, skipped: Bool) {
        guard !data.isEmpty, let pattern = imagePattern else { return (source, false) }
        var remaining = limit
        var skipped = false
        let sizes = data.mapValues(pictureBytes)
        var out: [String] = []
        forEachLine(source) { line, inFence in
            guard !inFence, line.contains("![") else { return out.append(line) }
            let ns = line as NSString
            let result = NSMutableString(string: line)
            let spans = codeSpans(in: line)
            var offset = 0
            for match in pattern.matches(in: line, range: NSRange(location: 0, length: ns.length))
            where !spans.contains(where: { NSIntersectionRange($0, match.range).length > 0 }) {
                let url = pictureURL(match, in: ns)
                guard let picture = data[url], let size = sizes[url] else { continue }
                guard size <= remaining else {
                    skipped = true
                    continue
                }
                remaining -= size
                let alt = ns.substring(with: match.range(at: 1))
                let replacement = "![\(alt)](\(picture))"
                let range = NSRange(location: match.range.location + offset, length: match.range.length)
                result.replaceCharacters(in: range, with: replacement)
                offset += replacement.utf16.count - match.range.length
            }
            out.append(result as String)
        }
        return (out.joined(separator: "\n"), skipped)
    }

    /// Raw image bytes without decoding a second copy of a base64 data URL.
    public static func pictureBytes(_ data: String) -> Int {
        guard let comma = data.firstIndex(of: ","), data[..<comma].hasSuffix(";base64") else { return data.utf8.count }
        let padding = data.hasSuffix("==") ? 2 : (data.hasSuffix("=") ? 1 : 0)
        return max(0, data[data.index(after: comma)...].utf8.count * 3 / 4 - padding)
    }

    static let maxHighlightBytes = 16 * 1024

    /// Highlight only complete, named fences. Bound the main-actor HTML import even for generated or minified files.
    public static func highlightLanguage(_ language: String?, code: String, streaming: Bool) -> String? {
        guard !streaming, !code.isEmpty, code.utf8.count <= maxHighlightBytes,
            let alias = language?.split(whereSeparator: \.isWhitespace).first?.lowercased()
        else { return nil }
        // The file page's language keys (`FileKind`) and fence names, as the highlighter knows them.
        return [
            "shellscript": "bash", "shell": "bash", "tsx": "typescript", "jsx": "javascript", "html": "xml",
            "vue": "xml", "toml": "ini",
        ][alias] ?? alias
    }
}

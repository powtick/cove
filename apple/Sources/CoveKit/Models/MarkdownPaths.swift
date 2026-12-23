// Foundation parses Markdown on Apple platforms only.
#if canImport(Darwin)
    import Foundation

    /// Makes the full paths in a Markdown text's plain words links (design/files.md §6). Foundation's parser, CommonMark
    /// and GFM like the one that draws the conversation, says which words are plain text and where they stand in the
    /// source; the rule (``FileLinks/textPaths(_:platform:live:)``) reads them as they are drawn. Inline code, a link, a
    /// picture and a web address count as a word beside a path, and only a path whole within one style becomes a link.
    ///
    /// The parser also strikes out what stands between two single `~`, which start home paths (`~/a.md、~/b.md`); the
    /// source is given back with those escaped, so that only `~~` strikes, as on the desktop.
    struct MarkdownPaths {
        private let source: [UInt8]
        private let platform: Device.Platform
        /// The text as it is drawn, a line for each block, and for each scalar of plain text the bytes it is written with.
        private var scalars: [Unicode.Scalar] = []
        private var places: [MarkdownPositions.Place?] = []
        /// On Windows, the backslashes that end a line.
        private var lastBackslashes: Set<Int> = []
        /// The backslashes put before a single `~`, no part of any path.
        private var added: Set<Int> = []
        /// The single `~` that strike text out.
        private var tildes: [Int] = []

        /// The source with a link to each path; drawn, it reads as it did. On Windows a `\` at a line's end is drawn too:
        /// a folder's path ends in one, and Markdown takes it for a line break. `enabled`: files can be opened. A long reply
        /// is drawn again with every piece that arrives, so only the blocks this changes are parsed.
        static func linked(_ source: String, enabled: Bool, live: Bool, platform: Device.Platform) -> String {
            let blocks = MarkdownOutline.blocks(source)
            return blocks.enumerated().map { index, block in
                guard needsParsing(block, enabled: enabled, windows: DevicePath.isWindows(platform)),
                    var paths = MarkdownPaths(block, platform: platform)
                else { return block }
                if !paths.tildes.isEmpty {
                    let tildes = paths.tildes
                    let escaped = paths.edited(tildes.map { ($0..<$0, "\\") })
                    guard let again = MarkdownPaths(escaped, platform: platform) else { return block }
                    paths = again
                    paths.added = Set(tildes.enumerated().map { $0.offset + $0.element })
                }
                return paths.edited(paths.edits(enabled: enabled, live: live && index == blocks.count - 1))
            }.joined(separator: "\n")
        }

        /// Something in `block` may be a path in plain text, a single `~` may strike text out, or a `\` end a line.
        private static func needsParsing(_ block: String, enabled: Bool, windows: Bool) -> Bool {
            let bytes = Array(block.utf8)
            var tildes = 0
            for (at, byte) in bytes.enumerated() {
                let next = at + 1 < bytes.count ? bytes[at + 1] : 0x0A
                let isSeparator = byte == UInt8(ascii: "/") || (windows && byte == UInt8(ascii: "\\"))
                if byte == tilde { tildes += 1 }
                if tildes > 1 || (windows && byte == UInt8(ascii: "\\") && next == 0x0A) { return true }
                // Not a web address's `//`; `\\` starts a share.
                let isStart = isSeparator && next != 0x20 && next != 0x0A && next != UInt8(ascii: "/")
                guard enabled, isStart else { continue }
                // After `~`, a drive's `:`, or what isn't part of a word.
                let before = at > 0 ? bytes[at - 1] : 0x20
                if before >= 0x80 || before <= 0x20 || "([{\"',;!?:*_~\\>|".utf8.contains(before) { return true }
            }
            return false
        }

        private init?(_ source: String, platform: Device.Platform) {
            let options = AttributedString.MarkdownParsingOptions(
                interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible,
                appliesSourcePositionAttributes: true)
            // Not `NSAttributedString`: in an app the time it takes grows with the square of its runs.
            guard let text = try? AttributedString(markdown: source, options: options) else { return nil }
            self.source = Array(source.utf8)
            self.platform = platform
            read(text)
        }

        // MARK: - Reading the parsed text

        private mutating func append(_ scalar: Unicode.Scalar, at place: MarkdownPositions.Place? = nil) {
            scalars.append(scalar)
            places.append(place)
        }

        private mutating func read(_ text: AttributedString) {
            var positions = MarkdownPositions(source)
            var block: Int?
            var struckEnd: Int?
            for run in text.runs {
                let intents = run.presentationIntent?.components ?? []
                let isFirst = intents.isEmpty || intents.first?.identity != block
                if isFirst {
                    block = intents.first?.identity
                    append("\n")
                    positions.startBlock(
                        inTable: intents.contains { if case .tableCell = $0.kind { true } else { false } })
                }
                let inline = run.inlinePresentationIntent ?? []
                let isStruck = inline.contains(.strikethrough)
                if let end = struckEnd, isFirst || !isStruck {
                    tildes += tilde(after: end).map { [$0] } ?? []
                    struckEnd = nil
                }
                defer {
                    if isStruck {
                        if struckEnd == nil { tildes += positions.start.flatMap(tilde(before:)).map { [$0] } ?? [] }
                        struckEnd = positions.end
                    }
                }
                let position = run.markdownSourcePosition
                let words = Array(text.unicodeScalars[run.range])
                if !inline.isDisjoint(with: [.softBreak, .lineBreak]) {
                    let backslash = positions.passBreak(hard: inline.contains(.lineBreak))
                    if let backslash, DevicePath.isWindows(platform) {
                        append("\\", at: backslash)
                        lastBackslashes.insert(backslash.lowerBound)
                    }
                    append("\n")
                } else if !inline.isDisjoint(with: [.inlineHTML, .blockHTML])
                    || intents.contains(where: { if case .codeBlock = $0.kind { true } else { false } })
                {
                    positions.pass(words, at: position, isLink: false)
                    append("\n")
                } else if inline.contains(.code) || run.link != nil || run.imageURL != nil {
                    positions.pass(words, at: position, isLink: run.link != nil)
                    append("x")
                } else {
                    let read = positions.read(words, at: position)
                    let inList = intents.dropFirst().first.map { if case .listItem = $0.kind { true } else { false } }
                    let box = isFirst && inList == true ? Self.taskBox(words) : 0
                    for (index, scalar) in words.enumerated() {
                        append(index < box ? "\n" : scalar, at: index < box ? nil : read[index])
                    }
                }
            }
        }

        /// The single `~` right before the words at `at`, past other styles' marks.
        private func tilde(before at: Int) -> Int? {
            var at = at - 1
            while at > 0, "*_`[!<".utf8.contains(source[at]) { at -= 1 }
            return at >= 0 && source[at] == Self.tilde && (at == 0 || source[at - 1] != Self.tilde) ? at : nil
        }

        /// The single `~` that ends what is struck out up to `at`.
        private func tilde(after at: Int) -> Int? {
            guard let at = source[at...].firstIndex(where: { $0 == Self.tilde || $0 == UInt8(ascii: "\n") }),
                source[at] == Self.tilde, at + 1 == source.count || source[at + 1] != Self.tilde
            else { return nil }
            return at
        }

        private static let tilde = UInt8(ascii: "~")

        /// The length of a task's `[ ]` or `[x]`, which stands before its words.
        private static func taskBox(_ words: [Unicode.Scalar]) -> Int {
            words.count > 3 && words[0] == "[" && " xX".unicodeScalars.contains(words[1]) && words[2] == "]"
                && words[3].properties.isWhitespace ? 3 : 0
        }

        // MARK: - Writing the links

        private typealias Edit = (range: Range<Int>, text: String)

        private func edits(enabled: Bool, live: Bool) -> [Edit] {
            let found = enabled ? FileLinks.textPaths(scalars, platform: platform, live: live) : []
            let edits = found.compactMap(edit)
            let linked = Set(edits.map { $0.range.upperBound - 1 })
            return edits + lastBackslashes.subtracting(linked).map { ($0..<($0 + 1), #"\\\"#) }
        }

        private func edited(_ edits: [Edit]) -> String {
            guard !edits.isEmpty else { return String(decoding: source, as: UTF8.self) }
            var result: [UInt8] = []
            var done = 0
            // The places are the parser's word: should two overlap, the first stands.
            for (range, text) in edits.sorted(by: { $0.range.lowerBound < $1.range.lowerBound })
            where range.lowerBound >= done {
                result += source[done..<range.lowerBound]
                result += text.utf8
                done = range.upperBound
            }
            result += source[done...]
            return String(decoding: result, as: UTF8.self)
        }

        /// The link to the path `found` in the drawn text, or nil when it is not whole within one style.
        private func edit(for found: Range<Int>) -> Edit? {
            guard let first = places[found.lowerBound] else { return nil }
            var range = first
            for index in found.dropFirst() {
                guard let place = places[index], place.lowerBound == range.upperBound else { return nil }
                range = range.lowerBound..<place.upperBound
            }
            var text = "[\(title(found))](\(SessionFileLink.url(carrying: link(found))))"
            // The line break the backslash also was.
            if lastBackslashes.contains(range.upperBound - 1) { text += "\\" }
            // `!` and a link would be a picture.
            let before = found.lowerBound - 1
            if before >= 0, scalars[before] == "!", places[before] == (range.lowerBound - 1)..<range.lowerBound {
                return ((range.lowerBound - 1)..<range.upperBound, "\\!\(text)")
            }
            return (range, text)
        }

        /// The path as it is written, for a link's title: a bracket or a last backslash can't end it early.
        private func title(_ found: Range<Int>) -> String {
            found.map { index in
                let written = String(decoding: source[places[index] ?? 0..<0], as: UTF8.self)
                let isOpen = written == "[" || written == "]" || (written == "\\" && index == found.upperBound - 1)
                return isOpen ? "\\\(written)" : written
            }.joined()
        }

        /// The path a link opens. On Windows the `\` before punctuation is the path's own (`C:\work\.cove\a.md`), unless
        /// the source escaped it on purpose.
        private func link(_ found: Range<Int>) -> String {
            if DevicePath.isWindows(platform) {
                let bytes = found.compactMap { places[$0] }.joined().filter { !added.contains($0) }.map { source[$0] }
                let written = String(decoding: bytes, as: UTF8.self)
                if FileLinks.isTextPath(written, platform: platform) { return written }
            }
            return String(String.UnicodeScalarView(scalars[found]))
        }
    }
#endif

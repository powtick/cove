// Foundation parses Markdown on Apple platforms only.
#if canImport(Darwin)
    import Foundation

    /// Finds the parser's words in the source. Its positions count the bytes of a block's own text, without what stands
    /// before each line of it (a quote's `>`, a list's indent) and with a table's `\|` as one; only a soft break and
    /// spaces at a line's end begin a new line in them, so after a `\` there, or in code over two lines, the count goes on.
    /// What is not where they say has no place.
    struct MarkdownPositions {
        /// The bytes that write one drawn character.
        typealias Place = Range<Int>

        private let source: [UInt8]
        /// Where each line starts.
        private let lines: [Int]
        private var inTable = false
        /// The column each line of the block's text starts at.
        private var firstColumn: Int?
        /// A column of the line being read, and the byte it is.
        private var known: (column: Int, at: Int)?
        /// White space before the text of the line being read, until its first word is found: a quote's line without its
        /// `>` keeps it in the count, others don't.
        private var margin = 0
        /// While no column is known: the block's line breaks so far, and the bytes read since the last.
        private var before = (bytes: 0, breaks: 0)
        /// Where the last run with a place starts.
        var start: Int? { known?.at }
        /// Where what was read so far ends.
        private(set) var end = 0

        /// The longest entity (`&CounterClockwiseContourIntegral;`).
        private static let longestEntity = 33
        /// How far past what was read a web address is looked for: marks and a new block may stand between.
        private static let reach = 256
        /// What may stand between the start of a line and its first word.
        private static let marks = Set("*_~`![<".utf8)

        init(_ source: [UInt8]) {
            self.source = source
            var lines = [0]
            for at in source.indices
            where Self.isLineEnd(source[at]) && !(source[at] == 0x0D && source[safe: at + 1] == 0x0A) {
                lines.append(at + 1)
            }
            self.lines = lines
        }

        mutating func startBlock(inTable: Bool) {
            self.inTable = inTable
            firstColumn = nil
            known = nil
            before = (0, 0)
        }

        /// The bytes each of a run's scalars is written with, its escape with it.
        mutating func read(
            _ words: [Unicode.Scalar], at position: AttributedString.MarkdownSourcePosition?
        ) -> [Place?] {
            var places = [Place?](repeating: nil, count: words.count)
            // What follows a mail address goes on right after it and has no position.
            guard let position, let at = position.startLine > 0 ? start(of: words, at: position) : end else {
                return places
            }
            let found = self.places(of: words, at: at)
            places.replaceSubrange(found.indices, with: found)
            end = max(end, found.last?.upperBound ?? end)
            return places
        }

        /// Passes a run whose words are not wanted. `isLink`: a web address on its own has no position or a wrong one, and
        /// is written as it is drawn.
        mutating func pass(
            _ words: [Unicode.Scalar], at position: AttributedString.MarkdownSourcePosition?, isLink: Bool
        ) {
            guard let position, let start = start(of: words, at: position, isLink: isLink) else {
                let reach = end..<min(source.count, end + Self.reach)
                let bytes = words.reduce(0) { $0 + UTF8.width($1) }
                if let at = reach.first(where: { places(of: words, at: $0).count == words.count }) { end = at + bytes }
                if known == nil { before.bytes += bytes }
                return
            }
            end = max(end, start)
            for _ in position.startLine..<max(position.startLine, position.endLine) { _ = passBreak(hard: false) }
            if let known, position.endColumn >= known.column {
                end = max(end, byte(at: position.endColumn + 1, from: known))
            }
        }

        /// Passes a line break; gives the backslash that made it.
        mutating func passBreak(hard: Bool) -> Place? {
            var at = end
            while at < source.count, !Self.isLineEnd(source[at]) { at += 1 }
            let next = textStart(at: at)
            if hard, at > end, source[at - 1] == UInt8(ascii: "\\") {
                end = next
                return (at - 1)..<at
            }
            end = next
            margin = source[..<next].reversed().prefix { $0 == 0x20 || $0 == 0x09 }.count
            if known == nil { before = (0, before.breaks + 1) }
            known = firstColumn.map { ($0, next) }
            return nil
        }

        // MARK: - Places

        /// The byte a run starts at, or nil when its words are not there.
        private mutating func start(
            of words: [Unicode.Scalar], at position: AttributedString.MarkdownSourcePosition, isLink: Bool = false
        ) -> Int? {
            let column = position.startColumn
            if let known {
                let starts = (margin > 0 ? [0, margin, margin - 1] : [0]).filter { column - $0 >= known.column }
                    .map { byte(at: column - $0, from: known) }
                let whole = starts.first { places(of: words, at: $0).count == words.count }
                guard let at = whole ?? starts.first(where: { isWritten(words, at: $0) }), !isLink || isMarked(at)
                else {
                    return nil
                }
                margin = 0
                self.known = (column, at)
                return at
            }
            guard let line = lines[safe: position.startLine - 1] else { return nil }
            var at = line + column - 1
            if isLink, !isWritten(words, at: at) || !isMarked(at) { return nil }
            var textStart = at - before.bytes
            if before.breaks > 0 || (!isWritten(words, at: at) && isDefinition(at: line)) {
                // The parser puts a paragraph where the link definitions before it start.
                textStart = before.breaks > 0 ? skipMargin(from: line) : afterDefinitions(from: line)
                at = textStart + before.bytes
                while !isWritten(words, at: at), let mark = source[safe: at], Self.marks.contains(mark) { at += 1 }
                guard isWritten(words, at: at) else { return nil }
            } else {
                while textStart > line, isMarked(textStart) { textStart -= 1 }
            }
            firstColumn = column - (at - textStart)
            known = (column, at)
            return at
        }

        /// A mark stands before `at`, as before a link's title and a web address in `<>`.
        private func isMarked(_ at: Int) -> Bool {
            source[safe: at - 1].map(Self.marks.contains) ?? false
        }

        /// The line at `line` is a link definition (`[1]: https://example.org`).
        private func isDefinition(at line: Int) -> Bool {
            let text = source[skipMargin(from: line)...].prefix { !Self.isLineEnd($0) }
            return text.first == UInt8(ascii: "[") && text.contains(UInt8(ascii: ":"))
        }

        private func afterDefinitions(from line: Int) -> Int {
            var line = line
            while isDefinition(at: line) {
                line = textStart(at: source[line...].firstIndex(where: Self.isLineEnd) ?? source.count)
            }
            return line
        }

        /// The byte at a column of the line `known` is in.
        private func byte(at column: Int, from known: (column: Int, at: Int)) -> Int {
            var at = known.at
            for _ in known.column..<column where at < source.count {
                if Self.isLineEnd(source[at]) {
                    at = textStart(at: at)
                } else {
                    at +=
                        inTable && source[at] == UInt8(ascii: "\\") && source[safe: at + 1] == UInt8(ascii: "|") ? 2 : 1
                }
            }
            return at
        }

        /// Where the block's text goes on after the line that ends at `at`.
        private func textStart(at end: Int) -> Int {
            skipMargin(from: end + (source[safe: end] == 0x0D && source[safe: end + 1] == 0x0A ? 2 : 1))
        }

        private func skipMargin(from start: Int) -> Int {
            var at = min(start, source.count)
            while let byte = source[safe: at], byte == 0x20 || byte == 0x09 || byte == UInt8(ascii: ">") { at += 1 }
            return at
        }

        private static func isLineEnd(_ byte: UInt8) -> Bool { byte == 0x0A || byte == 0x0D }

        // MARK: - Words

        /// The bytes that write each of `words` from `at` on, as far as they are there.
        private func places(of words: [Unicode.Scalar], at start: Int) -> [Place] {
            var places: [Place] = []
            var at = start
            for index in words.indices {
                guard let length = length(of: words[index...], at: at) else { break }
                places.append(at..<(at + length))
                at += length
            }
            return places
        }

        private func isWritten(_ words: [Unicode.Scalar], at: Int) -> Bool {
            length(of: words[...], at: at) != nil
        }

        /// How many bytes write the first of `words` at `at`: itself, an escape or an entity; nil when it isn't there.
        private func length(of words: ArraySlice<Unicode.Scalar>, at: Int) -> Int? {
            guard let scalar = words.first, let byte = source[safe: at] else { return nil }
            if byte == UInt8(ascii: "\\"), scalar.isASCII, let next = source[safe: at + 1], next == UInt8(scalar.value),
                next.isPunctuation
            {
                return 2
            }
            if byte == UInt8(ascii: "&"), let length = entity(at: at) {
                // An unknown name is drawn as it is.
                let isDrawn =
                    words.count >= length && zip(words, source[at..<(at + length)]).allSatisfy { $0.value == $1 }
                if !isDrawn { return length }
            }
            guard let own = UTF8.encode(scalar) else { return nil }
            return source[at...].starts(with: own) ? own.count : nil
        }

        private func entity(at start: Int) -> Int? {
            for at in (start + 1)..<min(source.count, max(start + 1, start + Self.longestEntity)) {
                if source[at] == UInt8(ascii: ";") { return at + 1 - start }
                guard
                    source[at] == UInt8(ascii: "#") || UnicodeScalar(source[at]).properties.isAlphabetic
                        || (0x30...0x39).contains(source[at])
                else { return nil }
            }
            return nil
        }
    }

    extension UInt8 {
        fileprivate var isPunctuation: Bool {
            (0x21...0x2F).contains(self) || (0x3A...0x40).contains(self) || (0x5B...0x60).contains(self)
                || (0x7B...0x7E).contains(self)
        }
    }

    extension Array {
        fileprivate subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
    }
#endif

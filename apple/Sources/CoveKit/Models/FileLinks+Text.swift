import Foundation

/// Full paths in plain text (design/files.md §6): the same rule as `textPaths` in `design/fixtures/file-links.js`.
extension FileLinks {
    /// How far past a path in plain text its line is looked for.
    private static let lineWindow = 64

    /// ASCII marks a path in plain text may come right after, and those that may come right after it. `=` and `>` are
    /// none: `HOME=/srv/app/a.md` and `>/tmp/out.txt` are code.
    private static let opens = Set("([{\"',;!?:".unicodeScalars)
    private static let closes = Set(")]}\"',;".unicodeScalars)
    private static let stops = Set(".!?:".unicodeScalars)

    /// `，`, `（`, `。`, `→`: punctuation and symbols beyond ASCII.
    private static func isWideMark(_ scalar: Unicode.Scalar) -> Bool {
        !scalar.isASCII
            && (CharacterSet.punctuationCharacters.contains(scalar) || CharacterSet.symbols.contains(scalar))
    }

    private static func isLatinWord(_ scalar: Unicode.Scalar) -> Bool {
        scalar.isASCII && scalar.properties.isAlphabetic || ("0"..."9").contains(scalar)
    }

    /// A path may start at `at`: nothing, white space or a mark before it. A `:` or a quote right after a Latin letter
    /// or a digit belongs to that word (`mini:/srv/a.md`, `"$HOME"/a/b.md`).
    private static func mayStart(_ text: [Unicode.Scalar], _ at: Int) -> Bool {
        guard at > 0 else { return true }
        let before = text[at - 1]
        if before.properties.isWhitespace || isWideMark(before) { return true }
        guard opens.contains(before) else { return false }
        return !(before == ":" || before == "\"" || before == "'") || at < 2 || !isLatinWord(text[at - 2])
    }

    /// A path may end at `at`: nothing, white space or a closing mark after it; `.`, `!`, `?` and `:` only when no more
    /// of the same word follows (`b.md?` but not `b.md?x=1`).
    private static func mayEnd(_ text: [Unicode.Scalar], _ at: Int) -> Bool {
        let closed = { (at: Int) in
            at >= text.count || text[at].properties.isWhitespace || closes.contains(text[at]) || isWideMark(text[at])
        }
        if closed(at) { return true }
        var next = at
        while next < text.count, stops.contains(text[next]) { next += 1 }
        return next > at && (closed(next) || !text[next].isASCII)
    }

    /// Every bracket in `value` has its partner.
    private static func isBalanced(_ value: String) -> Bool {
        var open: [Unicode.Scalar] = []
        for scalar in value.unicodeScalars {
            switch scalar {
            case "(": open.append(")")
            case "[": open.append("]")
            case ")", "]": guard open.popLast() == scalar else { return false }
            default: break
            }
        }
        return open.isEmpty
    }

    /// `value` is a full path that plain text may link: a start from the root or the home, a folder, a name with a
    /// plain extension or the separator at its end, and no bracket without its partner.
    static func isTextPath(_ value: String, platform: Device.Platform) -> Bool {
        guard codePath(value, platform: platform) == value, isBalanced(value) else { return false }
        let windows = DevicePath.isWindows(platform)
        let path = lineSplit(value).rest
        let start = codeStartFor(path, windows: windows).start
        guard !start.isEmpty, !start.hasPrefix(".") else { return false }
        let parts = splitPath(path.dropFirst(start.count), windows: windows)
        guard parts.count > 1, !isCommand(start, parts), let last = parts.last else { return false }
        if last.isEmpty || named.contains(String(last)) { return true }
        let ending = last.utf8.reversed().prefix { $0 != UInt8(ascii: ".") }
        return !ending.isEmpty && ending.count < last.utf8.count
            && ending.allSatisfy {
                UnicodeScalar($0).properties.isAlphabetic && $0 < 0x80 || (0x30...0x39).contains($0)
            }
    }

    /// Where the run of path characters from `at` ends, looking no further than `limit`: a segment's without `,` and
    /// `'`, which end a path in plain text, as does a closing bracket the path did not open.
    private static func runEnd(_ text: [Unicode.Scalar], _ at: Int, limit: Int, windows: Bool) -> Int {
        var open: [Unicode.Scalar] = []
        var end = at
        while end < limit {
            let scalar = text[end]
            switch scalar {
            case "(": open.append(")")
            case "[": open.append("]")
            case ")", "]":
                guard open.popLast() == scalar else { return end }
            case "/", "_", "@", ".", "+", "-", "~": break
            case "\\" where windows: break
            default:
                guard isWord(scalar) else { return end }
            }
            end += 1
        }
        return end
    }

    nonisolated(unsafe) private static let lineAhead =
        /:[0-9]+(?::[0-9]+)?|#L[0-9]+(?:C[0-9]+)?(?:-L?[0-9]+(?:C[0-9]+)?)?/

    /// Where the path starting at `at` ends, or nil for none. `alone`: only white space comes before it on its line.
    private static func textPathEnd(
        _ text: [Unicode.Scalar], _ at: Int, alone: Bool, platform: Device.Platform
    ) -> Int? {
        let windows = DevicePath.isWindows(platform)
        let string = { (range: Range<Int>) in String(String.UnicodeScalarView(text[range])) }
        // Only a share's start is longer than a drive's.
        let reach = windows && text[at] == "\\" ? maxPath : 3
        let start = codeStartFor(string(at..<min(text.count, at + reach)), windows: windows).start
        guard !start.isEmpty, !start.hasPrefix(".") else { return nil }
        if alone {
            // The whole line, when the path is all there is on it: the only place its spaces can be told from the
            // sentence's.
            var line = at..<(text[at...].firstIndex(of: "\n") ?? text.count)
            while line.count > 1, text[line.upperBound - 1].properties.isWhitespace {
                line = at..<(line.upperBound - 1)
            }
            if text[line].contains(" "), isTextPath(string(line), platform: platform) { return line.upperBound }
        }
        let limit = min(text.count, at + maxPath + 1)
        var end = runEnd(text, at + start.unicodeScalars.count, limit: limit, windows: windows)
        let dots = text[at..<end].reversed().prefix { $0 == "." }.count
        end -= dots
        // `docs/.` ends a sentence; `docs/..` and `docs/...` are no folder's name.
        if dots > 1, endsInSeparator(string(at..<end), windows: windows) { return nil }
        if dots == 0, end < text.count, text[end] == ":" || text[end] == "#",
            let line = try? lineAhead.prefixMatch(in: string(end..<min(text.count, end + lineWindow)))
        {
            end += line.output.unicodeScalars.count
        }
        return mayEnd(text, end) && isTextPath(string(at..<end), platform: platform) ? end : nil
    }

    /// The full paths in a run of plain text, in order: each starts at the root or the home (`/`, `~/`; a drive, UNC,
    /// `\\?\`, `~\`, `~/` on Windows), has a folder, ends in a name with an extension of ASCII letters and digits (or a
    /// known name without one) or in the separator, and stands alone between white space and punctuation, which stay
    /// outside it. A path with spaces is one only when it is the whole line. `live`: the text is still arriving, so a
    /// path at its very end waits until what follows it is there.
    static func textPaths(
        _ text: [Unicode.Scalar], platform: Device.Platform = .linux, live: Bool = false
    ) -> [Range<Int>] {
        let windows = DevicePath.isWindows(platform)
        var found: [Range<Int>] = []
        var at = 0
        var isBlank = true
        while at < text.count {
            let first = text[at]
            let alone = isBlank
            isBlank = first == "\n" || (isBlank && first.properties.isWhitespace)
            let starts =
                first == "/" || first == "~"
                || (windows && (first == "\\" || (isLatinWord(first) && at + 1 < text.count && text[at + 1] == ":")))
            guard starts, mayStart(text, at), let end = textPathEnd(text, at, alone: alone, platform: platform) else {
                at += 1
                continue
            }
            if live, end == text.count || (end == text.count - 1 && (text[end] == "." || text[end] == ":")) { break }
            found.append(at..<end)
            at = end
        }
        return found
    }

    public static func textPaths(_ text: String, platform: Device.Platform = .linux, live: Bool = false) -> [String] {
        let scalars = Array(text.unicodeScalars)
        return textPaths(scalars, platform: platform, live: live).map {
            String(String.UnicodeScalarView(scalars[$0]))
        }
    }
}

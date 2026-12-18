import Foundation

/// Which words in a reply or a document name a file on the session's device, and which file, line and heading they
/// name (design/files.md §6). The same rules as `design/fixtures/file-links.js`, tested against `file-links.json`.
public enum FileLinks {
    /// What a link names: a path on the session's device ("" for a heading in the document itself), a line, a heading.
    public struct Target: Hashable, Sendable {
        public let path: String
        public let line: Int
        public let anchor: String?
    }

    /// One candidate returned by `fs/search` for fallback suffix matching.
    public struct SearchCandidate: Hashable, Sendable {
        public let path: String
        public let kind: String

        public init(path: String, kind: String) {
            self.path = path
            self.kind = kind
        }
    }

    /// Outcome of picking a unique file by path ending among `fs/search` candidates.
    public enum SuffixMatch: Hashable, Sendable {
        case one(String)
        case none
        case several
    }

    /// Names that are files without an extension (when given with a folder or path start).
    private static let named: Set<String> = [
        "Dockerfile", "Containerfile", "Makefile", "GNUmakefile", "Justfile", "Gemfile", "Rakefile", "Podfile",
        "Brewfile", "Procfile", "Vagrantfile", "LICENSE", "README", "CHANGELOG",
    ]

    /// `:34`, `:34:5`, `#L34`, `#L34-L40`, `#L34C5` at the end.
    nonisolated(unsafe) private static let linePattern = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/

    private static func isSegment(_ segment: Substring) -> Bool {
        guard !segment.isEmpty, !segment.allSatisfy({ $0 == "." }) else { return false }
        return segment.unicodeScalars.allSatisfy { scalar in
            CharacterSet.letters.contains(scalar) || CharacterSet.decimalDigits.contains(scalar)
                || CharacterSet.nonBaseCharacters.contains(scalar) || "_@.+-(),'~[]".unicodeScalars.contains(scalar)
                || scalar.properties.numericType != nil
        }
    }

    private static func lineSplit(_ value: String) -> (rest: String, line: Int) {
        guard let match = value.firstMatch(of: linePattern) else { return (value, 0) }
        let number = Int(match.1 ?? match.2 ?? "") ?? 0
        return (String(value[..<match.range.lowerBound]), number)
    }

    /// An inline code span as a file link (`src/chart.py:34`, `./README.md`, `~/notes/周报 2026.md`), or nil for a bare
    /// name or other code.
    public static func codePath(_ text: String) -> String? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 1024, !value.contains("://"),
            value.rangeOfCharacter(from: CharacterSet(charactersIn: "\0\\|&;<>$`\"*?{}=\n\t")) == nil
        else { return nil }
        let path = lineSplit(value).rest
        guard !path.isEmpty, !path.hasSuffix("/") else { return nil }
        let start = ["~/", "../", "./", "/"].first(where: { path.hasPrefix($0) }) ?? ""
        let parts = path.dropFirst(start.count).split(separator: "/", omittingEmptySubsequences: false)
        let last = parts.last ?? ""
        let folders = parts.dropLast()
        guard !start.isEmpty || !folders.isEmpty else { return nil }
        for part in folders {
            if part == ".." && start != "/" { continue }
            guard part.split(separator: " ", omittingEmptySubsequences: false).allSatisfy(isSegment) else { return nil }
        }
        let words = last.split(separator: " ", omittingEmptySubsequences: false)
        guard words.allSatisfy(isSegment) else { return nil }
        if path.contains(" ") {
            if words.dropLast().contains(where: { !FileKind.extensionOf(String($0)).isEmpty }) { return nil }
            for folder in folders {
                let folderWords = folder.split(separator: " ", omittingEmptySubsequences: false)
                if folderWords.count > 1, folderWords.contains(where: { !FileKind.extensionOf(String($0)).isEmpty }) {
                    return nil
                }
            }
        }
        let ext = FileKind.extensionOf(String(last))
        if ext.isEmpty && !named.contains(String(last)) { return nil }
        return value
    }

    private static func safe(_ value: String) -> Bool {
        !value.isEmpty && !value.contains("\\")
            && !value.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f })
    }

    /// A Markdown link destination as a file link, or nil for web addresses, mail, other schemes and another host's
    /// `file://`. Percent escapes are decoded; a `file:///` URL keeps its `#L34` or heading.
    public static func hrefPath(_ href: String) -> String? {
        guard !href.isEmpty, href.count <= 4096 else { return nil }
        if href.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) != nil {
            guard href.range(of: #"^file:///(?!/)"#, options: [.regularExpression, .caseInsensitive]) != nil,
                let parts = URLComponents(string: href), parts.host?.isEmpty != false, parts.query == nil,
                let path = parts.percentEncodedPath.removingPercentEncoding, safe(path), path != "/"
            else { return nil }
            return path + (parts.percentEncodedFragment.map { "#" + ($0.removingPercentEncoding ?? $0) } ?? "")
        }
        guard !href.hasPrefix("//"), !href.hasPrefix("?"), let value = href.removingPercentEncoding, safe(value)
        else { return nil }
        if value.hasPrefix("#") { return value.count > 1 ? value : nil }
        let path = value.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
        guard !path.isEmpty, !path.hasSuffix("/") else { return nil }
        return value
    }

    private static func resolve(_ dir: String, _ rel: String) -> String? {
        var out = dir.split(separator: "/").map(String.init)
        for part in rel.split(separator: "/", omittingEmptySubsequences: false) {
            if part.isEmpty || part == "." { continue }
            if part == ".." {
                guard !out.isEmpty else { return nil }
                out.removeLast()
            } else {
                out.append(String(part))
            }
        }
        return "/" + out.joined(separator: "/")
    }

    private static func inside(_ path: String, _ dir: String) -> Bool {
        let trimmed = dir.hasSuffix("/") ? String(dir.dropLast()) : dir
        return dir == "/" || path == dir || path.hasPrefix(trimmed + "/")
    }

    /// The file a link names, its line and heading. A relative link starts at `base` (the document's folder) or else
    /// at the session folder `root`, and may use `..` only while it stays inside it; `~/` starts at the home.
    public static func linkedFile(_ link: String, root: String?, home: String?, base: String? = nil) -> Target? {
        guard !link.isEmpty, !link.contains("\\"), !link.contains("\0") else { return nil }
        let (rest, line) = lineSplit(link)
        var raw = rest
        var anchor: String?
        if let hash = raw.firstIndex(of: "#") {
            anchor = String(raw[raw.index(after: hash)...])
            raw = String(raw[..<hash])
        }
        if anchor?.isEmpty == true { anchor = nil }
        if raw.isEmpty { return anchor.map { Target(path: "", line: line, anchor: $0) } }
        if raw.hasPrefix("//") { return nil }
        if raw.hasPrefix("/") {
            guard let path = resolve("/", raw), path != "/" else { return nil }
            return Target(path: path, line: line, anchor: anchor)
        }
        if raw.hasPrefix("~/") {
            guard let home, home.hasPrefix("/"), let path = resolve(home, String(raw.dropFirst(2))),
                inside(path, home), path != home
            else { return nil }
            return Target(path: path, line: line, anchor: anchor)
        }
        guard let from = base?.hasPrefix("/") == true ? base : root, from.hasPrefix("/") else { return nil }
        let limit = root.map { $0.hasPrefix("/") && inside(from, $0) ? $0 : from } ?? from
        guard let path = resolve(from, raw), inside(path, limit), path != limit else { return nil }
        return Target(path: path, line: line, anchor: anchor)
    }

    private static func isRelativeFolderPath(_ raw: String) -> Bool {
        guard !raw.isEmpty, !raw.contains("\\"), !raw.contains("\0") else { return false }
        let lower = raw.lowercased()
        if raw.hasPrefix("/") || raw.hasPrefix("~/") || raw.hasPrefix("./") || raw.hasPrefix("../")
            || lower.hasPrefix("file:")
        {
            return false
        }
        let parts = raw.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count >= 2 && parts.allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    /// The relative folder path of a reply link eligible for a fallback suffix lookup (design/files.md §6),
    /// or nil for document links (with `base`), bare names, explicit starts (`/`, `~/`, `./`, `../`, `file:`),
    /// or empty / `.` / `..` segments.
    public static func suffixPath(_ link: String, base: String? = nil) -> String? {
        guard base == nil || base?.isEmpty == true, !link.isEmpty, !link.contains("\\"), !link.contains("\0") else {
            return nil
        }
        var raw = lineSplit(link).rest
        if let hash = raw.firstIndex(of: "#") { raw = String(raw[..<hash]) }
        return isRelativeFolderPath(raw) ? raw : nil
    }

    /// Picks the unique file among `fs/search` candidates whose absolute path ends with `"/" + path`
    /// (exact case, whole path segments, `kind == "file"`).
    public static func pickSuffixMatch(_ path: String, items: [SearchCandidate]) -> SuffixMatch {
        guard isRelativeFolderPath(path) else { return .none }
        let tail = "/" + path
        var matched: String?
        for item in items {
            guard item.kind == "file", item.path.hasPrefix("/"), item.path.hasSuffix(tail) else { continue }
            if let first = matched {
                if item.path != first { return .several }
            } else {
                matched = item.path
            }
        }
        return matched.map(SuffixMatch.one) ?? .none
    }

    /// A document's own resources, unlike a link the reader taps, are always inside the session.
    /// A leading slash means the session root. Decode once, after separating the query and fragment.
    public static func linkedResource(_ url: String, root: String?, base: String) -> String? {
        guard let root, root.hasPrefix("/"), base.hasPrefix("/"), inside(base, root) else {
            return nil
        }
        guard let value = resourcePath(url),
            let path = resolve(value.hasPrefix("/") ? root : base, value), inside(path, root), path != root
        else { return nil }
        return path
    }

    static func resourcePath(_ url: String) -> String? {
        guard url.utf8.count <= 4096 else { return nil }
        let raw = url.trimmingCharacters(in: .whitespacesAndNewlines).prefix { $0 != "?" && $0 != "#" }
        guard let value = String(raw).removingPercentEncoding, safe(value),
            !value.hasPrefix("//"), !value.hasPrefix("~"),
            value.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) == nil
        else { return nil }
        return value
    }

    /// GitHub's heading anchor: lowercased, punctuation dropped, spaces to `-`; repeats get `-1`, `-2`, … in order.
    public static func slug(_ text: String, seen: inout [String: Int]) -> String {
        let base = slug(text)
        let n = seen[base, default: 0]
        seen[base] = n + 1
        return n == 0 ? base : "\(base)-\(n)"
    }

    public static func slug(_ text: String) -> String {
        let kept = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().unicodeScalars.filter { scalar in
            CharacterSet.letters.contains(scalar) || CharacterSet.decimalDigits.contains(scalar)
                || CharacterSet.nonBaseCharacters.contains(scalar) || scalar.properties.numericType != nil
                || CharacterSet.whitespaces.contains(scalar) || scalar == "_" || scalar == "-"
        }
        return String(String.UnicodeScalarView(kept)).replacingOccurrences(
            of: #"\s"#, with: "-", options: .regularExpression)
    }
}

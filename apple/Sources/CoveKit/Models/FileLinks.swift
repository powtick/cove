import Foundation

/// Which words in a reply or a document name a file or a folder on the session's device, and which one, which line and
/// which heading they name (design/files.md §6). The same rules as `design/fixtures/file-links.js`, tested against
/// `file-links.json`.
public enum FileLinks {
    /// What a link names: a path on the session's device ("" for a heading in the document itself) with a line and a
    /// heading, or a folder.
    public struct Target: Hashable, Sendable {
        public let path: String
        public let line: Int
        public let anchor: String?
        public var folder = false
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
    static let named: Set<String> = [
        "Dockerfile", "Containerfile", "Makefile", "GNUmakefile", "Justfile", "Gemfile", "Rakefile", "Podfile",
        "Brewfile", "Procfile", "Vagrantfile", "LICENSE", "README", "CHANGELOG",
    ]

    /// `:34`, `:34:5`, `#L34`, `#L34-L40`, `#L34C5` at the end.
    nonisolated(unsafe) private static let linePattern = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/

    private static let posixBadChars = CharacterSet(charactersIn: "\0\\|&;<>$`\"*?{}=\n\t")
    private static let windowsBadChars = CharacterSet(charactersIn: "\0|&;<>$`\"*?{}=\n\t")

    /// Letters and digits of any script.
    static func isWord(_ scalar: Unicode.Scalar) -> Bool {
        CharacterSet.letters.contains(scalar) || CharacterSet.decimalDigits.contains(scalar)
            || CharacterSet.nonBaseCharacters.contains(scalar) || scalar.properties.numericType != nil
    }

    private static func isSegment(_ segment: Substring) -> Bool {
        guard !segment.isEmpty, !segment.allSatisfy({ $0 == "." }) else { return false }
        return segment.unicodeScalars.allSatisfy { isWord($0) || "_@.+-(),'~[]".unicodeScalars.contains($0) }
    }

    /// The path ends in the platform's separator.
    static func endsInSeparator(_ path: String, windows: Bool) -> Bool {
        path.hasSuffix("/") || (windows && path.hasSuffix("\\"))
    }

    static func splitPath(_ path: Substring, windows: Bool) -> [Substring] {
        path.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || (windows && $0 == "\\") })
    }

    static func lineSplit(_ value: String) -> (rest: String, line: Int) {
        guard let last = value.utf8.last, (0x30...0x39).contains(last), let match = value.firstMatch(of: linePattern)
        else { return (value, 0) }
        let number = Int(match.1 ?? match.2 ?? "") ?? 0
        return (String(value[..<match.range.lowerBound]), number)
    }

    private static func windowsCodeStart(_ path: String) -> (start: String, abs: Bool) {
        if let range = path.range(of: #"^\\\\\?\\[A-Za-z]:[\\/]"#, options: .regularExpression) {
            return (String(path[range]), true)
        }
        if let range = path.range(
            of: #"^\\\\\?\\UNC\\([^\\/]+)\\([^\\/]+)\\"#, options: [.regularExpression, .caseInsensitive])
        {
            let prefix = String(path[range])
            let parts = prefix.dropFirst(8).split(separator: "\\")
            if parts.count >= 2, isSegment(parts[0]), isSegment(parts[1]) {
                return (prefix, true)
            }
        }
        if let range = path.range(of: #"^[A-Za-z]:[\\/]"#, options: .regularExpression) {
            return (String(path[range]), true)
        }
        if let range = path.range(of: #"^\\\\([^\\/]+)\\([^\\/]+)\\"#, options: .regularExpression) {
            let prefix = String(path[range])
            let parts = prefix.dropFirst(2).split(separator: "\\")
            if parts.count >= 2, isSegment(parts[0]), isSegment(parts[1]) {
                return (prefix, true)
            }
        }
        if let range = path.range(of: #"^(?:~[\\/]|\.{1,2}[\\/])"#, options: .regularExpression) {
            return (String(path[range]), false)
        }
        return ("", false)
    }

    static func codeStartFor(_ path: String, windows: Bool) -> (start: String, abs: Bool) {
        if windows { return windowsCodeStart(path) }
        let start = ["~/", "../", "./", "/"].first(where: { path.hasPrefix($0) }) ?? ""
        return (start, start == "/")
    }

    /// Words with spaces between them that are not one name: more than the last has an extension.
    private static func validSpaces(folders: ArraySlice<Substring>, words: [Substring]) -> Bool {
        let named = { (word: Substring) in !FileKind.extensionOf(String(word)).isEmpty }
        return !words.dropLast().contains(where: named)
            && !folders.contains { folder in
                let words = folder.split(separator: " ", omittingEmptySubsequences: false)
                return words.count > 1 && words.contains(where: named)
            }
    }

    /// A command and what it works on (`cd docs/architecture/`, `/review src/a.ts`): a space in the first name after
    /// no start or the root.
    static func isCommand(_ start: String, _ parts: [Substring]) -> Bool {
        (start.isEmpty || start == "/") && parts.first?.contains(" ") == true
    }

    /// The longest path a link takes from text.
    static let maxPath = 1024

    /// An inline code span as a link to a file (`src/chart.py:34`, `./README.md`, `~/notes/周报 2026.md`) or, ending in
    /// the separator, a folder (`docs/architecture/`), or nil for a bare name, a start alone (`/`, `~/`) or other code.
    public static func codePath(_ text: String, platform: Device.Platform = .linux) -> String? {
        let windows = DevicePath.isWindows(platform)
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let checked = windows && value.hasPrefix(#"\\?\"#) ? String(value.dropFirst(4)) : value
        let bad = windows ? windowsBadChars : posixBadChars
        guard !value.isEmpty, value.count <= maxPath, !checked.contains("://"),
            checked.rangeOfCharacter(from: bad) == nil
        else { return nil }
        let written = lineSplit(value).rest
        let folder = endsInSeparator(written, windows: windows)
        if folder, written != value { return nil }
        let path = folder ? String(written.dropLast()) : written
        guard !path.isEmpty else { return nil }
        let (start, abs) = codeStartFor(path, windows: windows)
        if windows, start.isEmpty, path.hasPrefix("\\") || path.hasPrefix("/") { return nil }
        let parts = splitPath(path.dropFirst(start.count), windows: windows)
        let last = parts.last ?? ""
        let folders = parts.dropLast()
        guard !start.isEmpty || !folders.isEmpty else { return nil }
        for part in folders {
            if part == ".." && !abs { continue }
            guard part.split(separator: " ", omittingEmptySubsequences: false).allSatisfy(isSegment) else { return nil }
        }
        let words = last.split(separator: " ", omittingEmptySubsequences: false)
        guard words.allSatisfy(isSegment), validSpaces(folders: folders, words: words) else { return nil }
        if folder { return isCommand(start, parts) || !validSpaces(folders: parts[...], words: []) ? nil : value }
        return FileKind.extensionOf(String(last)).isEmpty && !named.contains(String(last)) ? nil : value
    }

    private static func safe(_ value: String, windows: Bool) -> Bool {
        !value.isEmpty && (windows || !value.contains("\\"))
            && !value.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f })
    }

    private static func isWindowsRootOnly(_ path: String) -> Bool {
        if let parsed = DevicePath.parseAbsolute(path, platform: .windows) {
            return parsed.segments.isEmpty
        }
        return path.range(of: #"^\\\\[^\\/]+$"#, options: .regularExpression) != nil
            || path.range(of: #"^[A-Za-z]:$"#, options: .regularExpression) != nil
    }

    /// A Markdown link destination as a link to a file or a folder, or nil for web addresses, mail, other schemes,
    /// another host's `file://` and the device's root or the home alone. Percent escapes are decoded; a `file:///` URL keeps its `#L34` or heading.
    public static func hrefPath(_ href: String, platform: Device.Platform = .linux) -> String? {
        let windows = DevicePath.isWindows(platform)
        guard !href.isEmpty, href.count <= 4096 else { return nil }
        let isWindowsDrive = windows && href.range(of: #"^[A-Za-z]:[\\/]"#, options: .regularExpression) != nil
        if !isWindowsDrive, href.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) != nil {
            guard href.range(of: #"^file:///(?!/)"#, options: [.regularExpression, .caseInsensitive]) != nil,
                let parts = URLComponents(string: href), parts.host?.isEmpty != false, parts.query == nil,
                let path = parts.percentEncodedPath.removingPercentEncoding, safe(path, windows: windows), path != "/"
            else { return nil }
            let fragment = parts.percentEncodedFragment.map { "#" + ($0.removingPercentEncoding ?? $0) } ?? ""
            if !windows { return path + fragment }
            guard path.range(of: #"^/[A-Za-z]:[\\/]"#, options: .regularExpression) != nil else { return nil }
            let winPath = String(path.dropFirst()).replacingOccurrences(of: "/", with: "\\")
            return isWindowsRootOnly(winPath) ? nil : winPath + fragment
        }
        guard !href.hasPrefix("//"), !href.hasPrefix("?"), let value = href.removingPercentEncoding,
            safe(value, windows: windows)
        else { return nil }
        if value.hasPrefix("#") { return value.count > 1 ? value : nil }
        let path = String(value.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
        guard !path.isEmpty, !["/", "~", "~/"].contains(path), !(windows && path == #"~\"#) else { return nil }
        if windows {
            if isWindowsRootOnly(path) || path.hasPrefix("//") { return nil }
            if (path.hasPrefix("/") || path.hasPrefix("\\")) && !DevicePath.isAbsolute(path, platform: .windows) {
                return nil
            }
        }
        return value
    }

    private static func relativeFolderParts(_ raw: String, windows: Bool) -> [String]? {
        guard !raw.isEmpty, windows || !raw.contains("\\"), !raw.contains("\0") else { return nil }
        let lower = raw.lowercased()
        if raw.hasPrefix("/") || raw.hasPrefix("~/") || raw.hasPrefix("./") || raw.hasPrefix("../")
            || lower.hasPrefix("file:")
        {
            return nil
        }
        if windows
            && (raw.hasPrefix("\\") || raw.hasPrefix(#"~\"#) || raw.hasPrefix(#".\"#) || raw.hasPrefix(#"..\"#)
                || raw.range(of: #"^[A-Za-z]:"#, options: .regularExpression) != nil)
        {
            return nil
        }
        let parts =
            windows
            ? raw.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\\" || $0 == "/" })
            : raw.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count >= 2, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
        return parts.map(String.init)
    }

    /// The link names a folder by how it is written: it ends in the separator, or in `.` or `..`.
    static func isFolderLink(_ link: String, platform: Device.Platform = .linux) -> Bool {
        let raw = lineSplit(link).rest.prefix { $0 != "#" }
        let last = splitPath(raw, windows: DevicePath.isWindows(platform)).last
        return !raw.isEmpty && (last == "" || last == "." || last == "..")
    }

    /// A Markdown link to `path` that can't be read as a file may name a folder: its name has no extension.
    public static func mayBeFolder(_ path: String, platform: Device.Platform = .linux) -> Bool {
        let name = DevicePath.basename(path, platform: platform)
        return !name.isEmpty && FileKind.extensionOf(name).isEmpty && !named.contains(name)
    }

    /// What a link names: a file, its line and heading, or a folder (``isFolderLink(_:platform:)``). A relative link
    /// starts at `base` (the document's folder) or else at the session folder `root`, and may use `..` only while it
    /// stays inside it; `~/` (and `~\` on Windows) starts at the home.
    public static func linkedFile(
        _ link: String,
        root: String?,
        home: String?,
        base: String? = nil,
        platform: Device.Platform = .linux
    ) -> Target? {
        let target = linkedPath(link, root: root, home: home, base: base, platform: platform)
        guard let target, isFolderLink(link, platform: platform) else { return target }
        return Target(path: target.path, line: 0, anchor: nil, folder: true)
    }

    private static func linkedPath(
        _ link: String, root: String?, home: String?, base: String?, platform: Device.Platform
    ) -> Target? {
        let windows = DevicePath.isWindows(platform)
        guard !link.isEmpty, windows || !link.contains("\\"), !link.contains("\0") else { return nil }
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
        if DevicePath.isAbsolute(raw, platform: platform) {
            guard let parsed = DevicePath.parseAbsolute(raw, platform: platform, strict: true),
                !parsed.segments.isEmpty
            else { return nil }
            return Target(path: DevicePath.formatAbsolute(parsed), line: line, anchor: anchor)
        }
        if raw.hasPrefix("~/") || (windows && raw.hasPrefix(#"~\"#)) {
            guard let home, DevicePath.isAbsolute(home, platform: platform),
                let path = DevicePath.resolveRelative(home, String(raw.dropFirst(2)), platform: platform, strict: true),
                DevicePath.isWithin(path, root: home, platform: platform),
                !DevicePath.samePath(path, home, platform: platform)
            else { return nil }
            return Target(path: path, line: line, anchor: anchor)
        }
        if windows
            && (raw.hasPrefix("\\") || raw.hasPrefix("/")
                || raw.range(of: #"^[A-Za-z]:"#, options: .regularExpression) != nil)
        {
            return nil
        }
        guard let from = base.flatMap({ DevicePath.isAbsolute($0, platform: platform) ? $0 : nil }) ?? root,
            DevicePath.isAbsolute(from, platform: platform)
        else { return nil }
        let limit =
            root.map {
                DevicePath.isAbsolute($0, platform: platform) && DevicePath.isWithin(from, root: $0, platform: platform)
                    ? $0 : from
            } ?? from
        // Only a folder can be the limit itself.
        guard let path = DevicePath.resolveRelative(from, raw, platform: platform, strict: true),
            DevicePath.isWithin(path, root: limit, platform: platform),
            isFolderLink(link, platform: platform) || !DevicePath.samePath(path, limit, platform: platform)
        else { return nil }
        return Target(path: path, line: line, anchor: anchor)
    }

    /// The relative folder path of a reply link eligible for a fallback suffix lookup (design/files.md §6),
    /// or nil for document links (with `base`), bare names, explicit starts, or empty / `.` / `..` segments.
    /// Normalized to `/` so it matches `fs/search` queries on every platform.
    public static func suffixPath(
        _ link: String,
        base: String? = nil,
        platform: Device.Platform = .linux
    ) -> String? {
        let windows = DevicePath.isWindows(platform)
        guard base == nil || base?.isEmpty == true, !link.isEmpty, windows || !link.contains("\\"),
            !link.contains("\0")
        else { return nil }
        var raw = lineSplit(link).rest
        if let hash = raw.firstIndex(of: "#") { raw = String(raw[..<hash]) }
        return relativeFolderParts(raw, windows: windows)?.joined(separator: "/")
    }

    /// Picks the unique file among `fs/search` candidates whose absolute path ends with the given relative folder
    /// path (whole path segments, `kind == "file"`; exact case on POSIX, case-insensitive on Windows).
    public static func pickSuffixMatch(
        _ path: String,
        items: [SearchCandidate],
        platform: Device.Platform = .linux
    ) -> SuffixMatch {
        let windows = DevicePath.isWindows(platform)
        guard let parts = relativeFolderParts(path, windows: windows) else { return .none }
        let want = windows ? parts.map { $0.lowercased() } : parts
        var matched: String?
        var matchedKey: String?
        for item in items {
            guard item.kind == "file", let parsed = DevicePath.parseAbsolute(item.path, platform: platform),
                parsed.segments.count >= want.count
            else { continue }
            let tail = parsed.segments.suffix(want.count)
            let same = zip(tail, want).allSatisfy { (windows ? $0.lowercased() : $0) == $1 }
            guard same else { continue }
            let key = DevicePath.comparisonKey(item.path, platform: platform)
            if let existingKey = matchedKey {
                if key != existingKey { return .several }
            } else {
                matched = item.path
                matchedKey = key
            }
        }
        return matched.map(SuffixMatch.one) ?? .none
    }

    /// A document's own resources, unlike a link the reader taps, are always inside the session.
    /// A leading slash means the session root. Decode once, after separating the query and fragment.
    public static func linkedResource(
        _ url: String,
        root: String?,
        base: String,
        platform: Device.Platform = .linux
    ) -> String? {
        let windows = DevicePath.isWindows(platform)
        guard let root, DevicePath.isAbsolute(root, platform: platform),
            DevicePath.isAbsolute(base, platform: platform),
            DevicePath.isWithin(base, root: root, platform: platform)
        else { return nil }
        guard let value = resourcePath(url, platform: platform) else { return nil }
        let fromRoot = value.hasPrefix("/") || (windows && value.hasPrefix("\\"))
        let target = fromRoot ? String(value.dropFirst()) : value
        guard let path = DevicePath.resolveRelative(fromRoot ? root : base, target, platform: platform, strict: true),
            DevicePath.isWithin(path, root: root, platform: platform),
            !DevicePath.samePath(path, root, platform: platform)
        else { return nil }
        return path
    }

    static func resourcePath(_ url: String, platform: Device.Platform = .linux) -> String? {
        let windows = DevicePath.isWindows(platform)
        guard url.utf8.count <= 4096 else { return nil }
        let raw = String(url.trimmingCharacters(in: .whitespacesAndNewlines).prefix { $0 != "?" && $0 != "#" })
        guard !raw.isEmpty,
            raw.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) == nil,
            !raw.hasPrefix("//"), !raw.hasPrefix("~"), !(windows && raw.hasPrefix(#"\\"#)),
            let value = raw.removingPercentEncoding, safe(value, windows: windows),
            !value.hasPrefix("//"), !value.hasPrefix("~"), !(windows && value.hasPrefix(#"\\"#)),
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

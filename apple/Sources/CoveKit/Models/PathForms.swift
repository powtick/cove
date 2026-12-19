import Foundation

/// Pure path syntax, containment, joining and display rules keyed by a device's platform.
/// Mirrors `design/fixtures/path-forms.js` and `backend/src/shared/path-forms.ts`:
/// Windows accepts drive letters, UNC and `\\?\` prefixes, either separator, case-insensitive
/// comparison, and `.`/`..` never above the root; POSIX keeps strict `/` and case-sensitivity,
/// treating `\` as an ordinary filename character.
public enum DevicePath {
    struct ParsedAbsolute: Equatable, Sendable {
        let rootKey: String
        let displayRoot: String
        let segments: [String]
        let isWindows: Bool
    }

    public static func isWindows(_ platform: Device.Platform) -> Bool {
        platform == .windows
    }

    private static func isASCIILetter(_ ch: Character?) -> Bool {
        guard let ch, let scalar = ch.unicodeScalars.first, ch.unicodeScalars.count == 1 else { return false }
        return (scalar.value >= 0x41 && scalar.value <= 0x5A) || (scalar.value >= 0x61 && scalar.value <= 0x7A)
    }

    private static func applySegments(_ base: [String], parts: [Substring], strict: Bool) -> [String]? {
        var out = base
        for part in parts {
            if part.isEmpty || part == "." { continue }
            if part == ".." {
                if out.isEmpty {
                    if strict { return nil }
                    continue
                }
                out.removeLast()
                continue
            }
            out.append(String(part))
        }
        return out
    }

    private static func stripWindowsExtendedPrefix(_ path: String) -> String {
        guard path.hasPrefix(#"\\?\"#) else { return path }
        let rest = String(path.dropFirst(4))
        if rest.count >= 4, rest.prefix(4).lowercased() == #"unc\"# {
            return #"\\"# + rest.dropFirst(4)
        }
        if rest.count >= 3, isASCIILetter(rest.first) {
            let idx1 = rest.index(after: rest.startIndex)
            let idx2 = rest.index(after: idx1)
            if rest[idx1] == ":", rest[idx2] == "\\" || rest[idx2] == "/" {
                return rest
            }
        }
        return path
    }

    private static func parseWindowsAbsolute(_ path: String, strict: Bool = false) -> ParsedAbsolute? {
        guard !path.isEmpty, !path.contains("\0") else { return nil }
        let normalized = stripWindowsExtendedPrefix(path).replacingOccurrences(of: "/", with: "\\")
        if normalized.count >= 3, isASCIILetter(normalized.first) {
            let idx1 = normalized.index(after: normalized.startIndex)
            let idx2 = normalized.index(after: idx1)
            if normalized[idx1] == ":", normalized[idx2] == "\\" {
                let letter = String(normalized[normalized.startIndex])
                let rest = normalized[normalized.index(after: idx2)...]
                guard
                    let segments = applySegments(
                        [], parts: rest.split(separator: "\\", omittingEmptySubsequences: false), strict: strict)
                else { return nil }
                return ParsedAbsolute(
                    rootKey: "\(letter.lowercased()):/",
                    displayRoot: "\(letter):\\",
                    segments: segments,
                    isWindows: true
                )
            }
        }
        guard normalized.hasPrefix(#"\\"#) else { return nil }
        let parts = normalized.dropFirst(2).split(separator: "\\", omittingEmptySubsequences: false)
        guard parts.count >= 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        let server = String(parts[0])
        let share = String(parts[1])
        guard let segments = applySegments([], parts: Array(parts.dropFirst(2)), strict: strict) else { return nil }
        return ParsedAbsolute(
            rootKey: "//\(server.lowercased())/\(share.lowercased())/",
            displayRoot: #"\\\#(server)\\#(share)"#,
            segments: segments,
            isWindows: true
        )
    }

    private static func parsePosixAbsolute(_ path: String, strict: Bool = false) -> ParsedAbsolute? {
        guard path.hasPrefix("/"), !path.contains("\0") else { return nil }
        guard
            let segments = applySegments(
                [], parts: path.dropFirst().split(separator: "/", omittingEmptySubsequences: false), strict: strict)
        else { return nil }
        return ParsedAbsolute(rootKey: "/", displayRoot: "/", segments: segments, isWindows: false)
    }

    static func parseAbsolute(_ path: String, platform: Device.Platform, strict: Bool = false) -> ParsedAbsolute? {
        isWindows(platform) ? parseWindowsAbsolute(path, strict: strict) : parsePosixAbsolute(path, strict: strict)
    }

    static func formatAbsolute(_ parsed: ParsedAbsolute) -> String {
        if !parsed.isWindows {
            return "/" + parsed.segments.joined(separator: "/")
        }
        if parsed.segments.isEmpty { return parsed.displayRoot }
        let joiner = parsed.displayRoot.hasSuffix("\\") ? "" : "\\"
        return parsed.displayRoot + joiner + parsed.segments.joined(separator: "\\")
    }

    /// Resolves `rel` against an absolute `base` path on `platform` and formats in native syntax.
    /// When `strict` is true, `..` past the root returns nil instead of clamping at the root.
    public static func resolveRelative(
        _ base: String,
        _ rel: String,
        platform: Device.Platform,
        strict: Bool = false
    ) -> String? {
        guard let parsed = parseAbsolute(base, platform: platform, strict: strict) else { return nil }
        let parts =
            isWindows(platform)
            ? rel.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\\" || $0 == "/" })
            : rel.split(separator: "/", omittingEmptySubsequences: false)
        guard let segments = applySegments(parsed.segments, parts: parts, strict: strict) else { return nil }
        return formatAbsolute(
            ParsedAbsolute(
                rootKey: parsed.rootKey,
                displayRoot: parsed.displayRoot,
                segments: segments,
                isWindows: parsed.isWindows
            ))
    }

    private static func comparableSegments(_ segments: [String], platform: Device.Platform) -> [String] {
        isWindows(platform) ? segments.map { $0.lowercased() } : segments
    }

    /// True when `path` is an absolute path in the platform's syntax (drive letter or UNC on Windows).
    public static func isAbsolute(_ path: String, platform: Device.Platform) -> Bool {
        parseAbsolute(path, platform: platform) != nil
    }

    /// A platform-normalized key for maps keyed by absolute path (Windows folds case and separators).
    public static func comparisonKey(_ path: String, platform: Device.Platform) -> String {
        guard let parsed = parseAbsolute(path, platform: platform) else { return path }
        return parsed.rootKey + comparableSegments(parsed.segments, platform: platform).joined(separator: "/")
    }

    public static func samePath(_ a: String, _ b: String, platform: Device.Platform) -> Bool {
        comparisonKey(a, platform: platform) == comparisonKey(b, platform: platform)
    }

    public static func sameName(_ a: String, _ b: String, platform: Device.Platform) -> Bool {
        isWindows(platform) ? a.lowercased() == b.lowercased() : a == b
    }

    /// True when `candidate` equals `root` or lies underneath it on `platform`.
    public static func isWithin(_ candidate: String, root: String, platform: Device.Platform) -> Bool {
        guard let parsedCandidate = parseAbsolute(candidate, platform: platform),
            let parsedRoot = parseAbsolute(root, platform: platform),
            parsedCandidate.rootKey == parsedRoot.rootKey
        else { return false }
        let rootSegments = comparableSegments(parsedRoot.segments, platform: platform)
        let candidateSegments = comparableSegments(parsedCandidate.segments, platform: platform)
        guard candidateSegments.count >= rootSegments.count else { return false }
        return zip(rootSegments, candidateSegments).allSatisfy(==)
    }

    /// The `/`-separated path of `target` relative to `root`, `""` when they are the same path, or
    /// `nil` when `target` is outside `root` on `platform`.
    public static func relative(_ target: String, to root: String, platform: Device.Platform) -> String? {
        guard let parsedRoot = parseAbsolute(root, platform: platform),
            let parsedTarget = parseAbsolute(target, platform: platform),
            parsedRoot.rootKey == parsedTarget.rootKey
        else { return nil }
        let rootSegments = comparableSegments(parsedRoot.segments, platform: platform)
        let targetSegments = parsedTarget.segments
        guard targetSegments.count >= rootSegments.count else { return nil }
        let targetKeys = comparableSegments(targetSegments, platform: platform)
        guard zip(rootSegments, targetKeys).allSatisfy(==) else { return nil }
        return targetSegments.dropFirst(rootSegments.count).joined(separator: "/")
    }

    /// Relative path formatted with the platform's native separator (`\` on Windows, `/` on POSIX).
    public static func displayRelative(_ target: String, to root: String, platform: Device.Platform) -> String? {
        guard let rel = relative(target, to: root, platform: platform) else { return nil }
        return isWindows(platform) ? rel.replacingOccurrences(of: "/", with: "\\") : rel
    }

    /// Joins a base directory and simple names with the platform's separator.
    public static func join(_ base: String, _ names: [String], platform: Device.Platform) -> String {
        let posixBase = base.hasPrefix("/") && !base.hasPrefix("//")
        let windows = isWindows(platform) && !posixBase
        let trimSet: (Character) -> Bool = windows ? { $0 == "\\" || $0 == "/" } : { $0 == "/" }
        let trimmedNames = names.compactMap { name -> String? in
            var s = Substring(name)
            while let first = s.first, trimSet(first) { s = s.dropFirst() }
            while let last = s.last, trimSet(last) { s = s.dropLast() }
            return s.isEmpty ? nil : String(s)
        }
        guard !trimmedNames.isEmpty else { return base }
        let sep = windows ? "\\" : "/"
        let normalizedBase = windows ? base.replacingOccurrences(of: "/", with: "\\") : base
        var trimmedBase = Substring(normalizedBase)
        while let last = trimmedBase.last, last == (windows ? "\\" : "/") {
            trimmedBase = trimmedBase.dropLast()
        }
        let joined =
            trimmedNames
            .map { windows ? $0.replacingOccurrences(of: "/", with: "\\") : $0 }
            .joined(separator: sep)
        if trimmedBase.isEmpty { return windows ? joined : "/\(joined)" }
        return "\(trimmedBase)\(sep)\(joined)"
    }

    public static func join(_ base: String, _ names: String..., platform: Device.Platform) -> String {
        join(base, names, platform: platform)
    }

    /// Joins a base directory and a relative path with the platform's separator.
    public static func joinRelative(_ base: String, _ relative: String, platform: Device.Platform) -> String {
        let parts =
            isWindows(platform)
            ? relative.split(whereSeparator: { $0 == "\\" || $0 == "/" }).map(String.init)
            : relative.split(separator: "/").map(String.init)
        return join(base, parts, platform: platform)
    }

    private static func isDrivePrefixOnly(_ value: String) -> Bool {
        value.count == 2 && isASCIILetter(value.first) && value.last == ":"
    }

    private static func hasDriveRootPrefix(_ value: String) -> Bool {
        guard value.count >= 3, isASCIILetter(value.first) else { return false }
        let idx1 = value.index(after: value.startIndex)
        let idx2 = value.index(after: idx1)
        return value[idx1] == ":" && (value[idx2] == "\\" || value[idx2] == "/")
    }

    /// The last segment of `path` in the platform's syntax (`""` for a root).
    public static func basename(_ path: String, platform: Device.Platform) -> String {
        if !isWindows(platform) {
            var trimmed = Substring(path)
            while trimmed.last == "/" { trimmed = trimmed.dropLast() }
            guard let slash = trimmed.lastIndex(of: "/") else { return String(trimmed) }
            return String(trimmed[trimmed.index(after: slash)...])
        }
        let stripped = stripWindowsExtendedPrefix(path)
        var trimmed = Substring(stripped)
        while let last = trimmed.last, last == "\\" || last == "/" { trimmed = trimmed.dropLast() }
        let trimmedStr = String(trimmed)
        if trimmedStr.isEmpty || isDrivePrefixOnly(trimmedStr) { return "" }
        if trimmedStr.hasPrefix(#"\\"#) {
            let rest = trimmedStr.dropFirst(2).split(
                omittingEmptySubsequences: false, whereSeparator: { $0 == "\\" || $0 == "/" })
            if rest.count <= 2 { return "" }
        }
        guard let sep = trimmedStr.lastIndex(where: { $0 == "\\" || $0 == "/" }) else { return trimmedStr }
        return String(trimmedStr[trimmedStr.index(after: sep)...])
    }

    /// Display title for a file or folder path (falls back to the root syntax like `/` or `C:\` at a root).
    public static func displayName(_ path: String, platform: Device.Platform) -> String {
        let base = basename(path, platform: platform)
        if !base.isEmpty { return base }
        return parseAbsolute(path, platform: platform)?.displayRoot ?? path
    }

    /// The directory part of `path` in the platform's syntax (`""` for a bare name; a root is its own parent).
    public static func dirname(_ path: String, platform: Device.Platform) -> String {
        if !isWindows(platform) {
            var trimmed = Substring(path)
            while trimmed.last == "/" { trimmed = trimmed.dropLast() }
            if trimmed.isEmpty && path.hasPrefix("/") { return "/" }
            guard let slash = trimmed.lastIndex(of: "/") else { return "" }
            return slash == trimmed.startIndex ? "/" : String(trimmed[..<slash])
        }
        let stripped = stripWindowsExtendedPrefix(path)
        var trimmed = Substring(stripped)
        while let last = trimmed.last, last == "\\" || last == "/" { trimmed = trimmed.dropLast() }
        let trimmedStr = String(trimmed)
        if isDrivePrefixOnly(trimmedStr) {
            guard hasDriveRootPrefix(stripped) else { return "" }
            return trimmedStr + (stripped.contains("\\") ? "\\" : "/")
        }
        if trimmedStr.hasPrefix(#"\\"#) {
            let rest = trimmedStr.dropFirst(2).split(
                omittingEmptySubsequences: false, whereSeparator: { $0 == "\\" || $0 == "/" })
            if rest.count <= 2 {
                return #"\\"# + rest.prefix(2).map(String.init).joined(separator: "\\")
            }
        }
        guard let sep = trimmedStr.lastIndex(where: { $0 == "\\" || $0 == "/" }) else { return "" }
        if trimmedStr.distance(from: trimmedStr.startIndex, to: sep) == 2, hasDriveRootPrefix(trimmedStr) {
            return String(trimmedStr.prefix(3))
        }
        return String(trimmedStr[..<sep])
    }

    /// The parent directory of `path`, or nil when already at a root or given a bare name.
    public static func parent(_ path: String, platform: Device.Platform) -> String? {
        guard !path.isEmpty else { return nil }
        if !isWindows(platform) {
            var trimmed = Substring(path)
            while trimmed.last == "/" { trimmed = trimmed.dropLast() }
            guard !trimmed.isEmpty, let slash = trimmed.lastIndex(of: "/") else { return nil }
            return slash == trimmed.startIndex ? "/" : String(trimmed[..<slash])
        }
        let stripped = stripWindowsExtendedPrefix(path)
        var trimmed = Substring(stripped)
        while let last = trimmed.last, last == "\\" || last == "/" { trimmed = trimmed.dropLast() }
        let trimmedStr = String(trimmed)
        if trimmedStr.isEmpty || isDrivePrefixOnly(trimmedStr) { return nil }
        if trimmedStr.hasPrefix(#"\\"#) {
            let parts = trimmedStr.dropFirst(2).split(
                omittingEmptySubsequences: false, whereSeparator: { $0 == "\\" || $0 == "/" })
            if parts.count <= 2 { return nil }
            return #"\\"# + parts.dropLast().map(String.init).joined(separator: "\\")
        }
        guard let sep = trimmedStr.lastIndex(where: { $0 == "\\" || $0 == "/" }) else { return nil }
        if trimmedStr.distance(from: trimmedStr.startIndex, to: sep) == 2, hasDriveRootPrefix(trimmedStr) {
            return "\(trimmedStr[trimmedStr.startIndex]):\\"
        }
        return String(trimmedStr[..<sep]).replacingOccurrences(of: "/", with: "\\")
    }

    public static func isHomeRelative(_ path: String, platform: Device.Platform) -> Bool {
        path == "~" || path.hasPrefix("~/") || (isWindows(platform) && path.hasPrefix(#"~\"#))
    }
}

import Foundation

/// How a file opens on the file page and which language its source is colored in (design/files.md §7), and whether
/// “Open” may hand it to another app (§8). The same rules as `design/fixtures/file-kinds.js`, tested against
/// `file-kinds.json`.
public struct FileKind: Hashable, Sendable {
    public enum View: String, Sendable {
        case markdown, html, csv, tsv, json, mermaid, svg, image, pdf, text, binary
    }

    public let view: View
    /// The language key (`python`, `typescript`, …); nil for plain text.
    public let language: String?

    public init(view: View, language: String?) {
        self.view = view
        self.language = language
    }

    /// Rendered views that also have a source to switch to.
    public var hasSource: Bool { [.markdown, .html, .csv, .tsv, .json, .mermaid, .svg].contains(view) }

    /// The name shown in the language menu.
    public static func languageName(_ language: String) -> String { languageNames[language] ?? language }

    /// Every language the menu lists, by name.
    public static var languages: [String] { languageNames.keys.sorted { languageName($0) < languageName($1) } }

    /// How a file named `name` opens. `binary`: the node found a NUL; a picture or PDF opens as such whatever it says.
    public static func of(
        _ name: String,
        first: String? = nil,
        binary: Bool = false,
        platform: Device.Platform = .linux
    ) -> FileKind {
        let ext = extensionOf(name, platform: platform)
        let base = lowerName(name, platform: platform)
        if ext == "pdf" { return FileKind(view: .pdf, language: nil) }
        if ext == "svg" { return FileKind(view: .svg, language: "xml") }
        if images.contains(ext) { return FileKind(view: .image, language: nil) }
        if binaries.contains(ext) || binary { return FileKind(view: .binary, language: nil) }
        let language = languageOf(name, first: first, platform: platform)
        if ext == "csv" { return FileKind(view: .csv, language: nil) }
        if ext == "tsv" || ext == "tab" { return FileKind(view: .tsv, language: nil) }
        if ext == "mmd" || ext == "mermaid" { return FileKind(view: .mermaid, language: nil) }
        if language == "markdown" { return FileKind(view: .markdown, language: language) }
        if language == "html" && ext != "svelte" { return FileKind(view: .html, language: language) }
        if language == "json", !base.hasSuffix(".lock"), !["jsonl", "ndjson", "jsonc", "json5"].contains(ext) {
            return FileKind(view: .json, language: language)
        }
        return FileKind(view: .text, language: language)
    }

    /// The language by whole name, then extension, then first line; nil for plain text.
    public static func languageOf(
        _ name: String,
        first: String? = nil,
        platform: Device.Platform = .linux
    ) -> String? {
        let base = lowerName(name, platform: platform)
        if let named = names[base] { return named }
        if base.hasPrefix("dockerfile.") || base.hasSuffix(".dockerfile") { return "dockerfile" }
        if base.hasPrefix(".env.") { return "shell" }
        let ext = extensionOf(base)
        if !ext.isEmpty, let language = extensions[ext] { return language }
        return fromFirstLine(first)
    }

    /// Whether “Open” may hand this file to another app: never a program, installer, script, link or folder, nor a
    /// file without an extension.
    public static func mayOpen(_ name: String, platform: Device.Platform = .linux) -> Bool {
        if name.hasSuffix("/") || name.hasSuffix("\\") { return false }
        let ext = extensionOf(name, platform: platform)
        return !ext.isEmpty && !notOpened.contains(ext)
    }

    /// The extension without its dot, lowercased; "" for none (a leading dot names a file).
    public static func extensionOf(_ name: String, platform: Device.Platform = .linux) -> String {
        let base = lowerName(name, platform: platform)
        guard let dot = base.lastIndex(of: "."), dot > base.startIndex else { return "" }
        return String(base[base.index(after: dot)...])
    }

    static func lowerName(_ name: String, platform: Device.Platform = .linux) -> String {
        let last: String
        if DevicePath.isWindows(platform) {
            last =
                name.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" })
                .last.map(String.init) ?? name
        } else {
            last = name.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? name
        }
        return (last.isEmpty ? name : last).lowercased()
    }

    private static func fromFirstLine(_ first: String?) -> String? {
        var line = (first ?? "").trimmingCharacters(in: .whitespaces)
        if line.hasPrefix("\u{FEFF}") { line.removeFirst() }
        if line.hasPrefix("#!") {
            let words = line.dropFirst(2).split(whereSeparator: \.isWhitespace).map(String.init)
            var program = words.first.map { String($0.split(separator: "/").last ?? "") } ?? ""
            if program == "env" {
                program = words.dropFirst().first(where: { !$0.hasPrefix("-") && !$0.contains("=") }) ?? ""
            }
            let bare = program.replacingOccurrences(of: #"[\d.]+$"#, with: "", options: .regularExpression)
            return shebangs[program] ?? shebangs[bare]
        }
        if line.range(of: #"^<\?xml\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return "xml" }
        if line.range(of: #"^(<!doctype html\b|<html[\s>])"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "html"
        }
        return nil
    }

    static let languageNames: [String: String] = [
        "c": "C",
        "cpp": "C++",
        "csharp": "C#",
        "css": "CSS",
        "diff": "Diff",
        "dockerfile": "Dockerfile",
        "go": "Go",
        "html": "HTML",
        "ini": "INI",
        "java": "Java",
        "javascript": "JavaScript",
        "json": "JSON",
        "jsx": "JSX",
        "kotlin": "Kotlin",
        "less": "Less",
        "lua": "Lua",
        "makefile": "Makefile",
        "markdown": "Markdown",
        "objectivec": "Objective-C",
        "php": "PHP",
        "protobuf": "Protocol Buffers",
        "python": "Python",
        "ruby": "Ruby",
        "rust": "Rust",
        "scss": "SCSS",
        "shell": "Shell",
        "sql": "SQL",
        "swift": "Swift",
        "toml": "TOML",
        "tsx": "TSX",
        "typescript": "TypeScript",
        "vue": "Vue",
        "xml": "XML",
        "yaml": "YAML",
    ]
    static let extensions: [String: String] = [
        "c": "c",
        "h": "c",
        "cc": "cpp",
        "cpp": "cpp",
        "cxx": "cpp",
        "c++": "cpp",
        "hh": "cpp",
        "hpp": "cpp",
        "hxx": "cpp",
        "cs": "csharp",
        "css": "css",
        "diff": "diff",
        "patch": "diff",
        "dockerfile": "dockerfile",
        "go": "go",
        "htm": "html",
        "html": "html",
        "xhtml": "html",
        "ini": "ini",
        "cfg": "ini",
        "conf": "ini",
        "editorconfig": "ini",
        "properties": "ini",
        "java": "java",
        "js": "javascript",
        "mjs": "javascript",
        "cjs": "javascript",
        "json": "json",
        "jsonc": "json",
        "json5": "json",
        "jsonl": "json",
        "ndjson": "json",
        "geojson": "json",
        "webmanifest": "json",
        "ipynb": "json",
        "jsx": "jsx",
        "kt": "kotlin",
        "kts": "kotlin",
        "less": "less",
        "lua": "lua",
        "mk": "makefile",
        "md": "markdown",
        "markdown": "markdown",
        "mdx": "markdown",
        "m": "objectivec",
        "mm": "objectivec",
        "php": "php",
        "proto": "protobuf",
        "py": "python",
        "pyi": "python",
        "pyw": "python",
        "rb": "ruby",
        "rake": "ruby",
        "gemspec": "ruby",
        "rs": "rust",
        "scss": "scss",
        "sass": "scss",
        "sh": "shell",
        "bash": "shell",
        "zsh": "shell",
        "ksh": "shell",
        "fish": "shell",
        "command": "shell",
        "env": "shell",
        "sql": "sql",
        "swift": "swift",
        "toml": "toml",
        "ts": "typescript",
        "mts": "typescript",
        "cts": "typescript",
        "tsx": "tsx",
        "vue": "vue",
        "svelte": "html",
        "xml": "xml",
        "plist": "xml",
        "xib": "xml",
        "storyboard": "xml",
        "svg": "xml",
        "yaml": "yaml",
        "yml": "yaml",
    ]
    static let names: [String: String?] = [
        "dockerfile": "dockerfile",
        "containerfile": "dockerfile",
        "makefile": "makefile",
        "gnumakefile": "makefile",
        "cmakelists.txt": "makefile",
        "justfile": "makefile",
        "gemfile": "ruby",
        "rakefile": "ruby",
        "podfile": "ruby",
        "vagrantfile": "ruby",
        "brewfile": "ruby",
        "fastfile": "ruby",
        ".bashrc": "shell",
        ".bash_profile": "shell",
        ".zshrc": "shell",
        ".zprofile": "shell",
        ".profile": "shell",
        ".env": "shell",
        ".gitconfig": "ini",
        ".npmrc": "ini",
        ".editorconfig": "ini",
        "package-lock.json": "json",
        "composer.lock": "json",
        "flake.lock": "json",
        "package.resolved": "json",
        "bun.lock": "json",
        "deno.lock": "json",
        "cargo.lock": "toml",
        "poetry.lock": "toml",
        "uv.lock": "toml",
        "pdm.lock": "toml",
        "pipfile": "toml",
        "pipfile.lock": "json",
        "pnpm-lock.yaml": "yaml",
        "podfile.lock": "yaml",
        "pubspec.lock": "yaml",
        "yarn.lock": nil,
        "gemfile.lock": nil,
        "mix.lock": nil,
        "go.sum": nil,
    ]
    static let shebangs: [String: String] = [
        "sh": "shell",
        "bash": "shell",
        "zsh": "shell",
        "ksh": "shell",
        "dash": "shell",
        "fish": "shell",
        "python": "python",
        "python2": "python",
        "python3": "python",
        "node": "javascript",
        "bun": "javascript",
        "deno": "typescript",
        "ts-node": "typescript",
        "tsx": "typescript",
        "ruby": "ruby",
        "php": "php",
        "lua": "lua",
        "swift": "swift",
    ]
    static let images: Set<String> = [
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "bmp",
        "ico",
        "avif",
        "heic",
        "heif",
        "tif",
        "tiff",
    ]
    static let binaries: Set<String> = [
        "zip",
        "gz",
        "tgz",
        "bz2",
        "xz",
        "7z",
        "rar",
        "tar",
        "dmg",
        "pkg",
        "iso",
        "app",
        "exe",
        "msi",
        "jar",
        "doc",
        "docx",
        "xls",
        "xlsx",
        "ppt",
        "pptx",
        "key",
        "numbers",
        "pages",
        "mp3",
        "m4a",
        "wav",
        "flac",
        "aac",
        "mp4",
        "mov",
        "m4v",
        "webm",
        "mkv",
        "avi",
        "ttf",
        "otf",
        "woff",
        "woff2",
        "sqlite",
        "db",
        "wasm",
        "o",
        "a",
        "so",
        "dylib",
    ]
    static let notOpened: Set<String> = [
        "app",
        "command",
        "tool",
        "terminal",
        "sh",
        "bash",
        "zsh",
        "csh",
        "ksh",
        "fish",
        "py",
        "pyw",
        "pyc",
        "rb",
        "pl",
        "php",
        "scpt",
        "scptd",
        "applescript",
        "workflow",
        "action",
        "pkg",
        "mpkg",
        "dmg",
        "iso",
        "exe",
        "msi",
        "bat",
        "cmd",
        "com",
        "ps1",
        "vbs",
        "jar",
        "webloc",
        "inetloc",
        "fileloc",
        "url",
        "desktop",
        "mobileconfig",
        "prefpane",
        "saver",
        "kext",
        "plugin",
        "bundle",
        "appex",
        "xpc",
        "dylib",
        "so",
    ]
}

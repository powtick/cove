import Foundation

/// A file on the remote session's device, named by a link in a reply or a document (design/files.md §6). Never
/// resolve this path on the phone.
public struct SessionFileLink: Hashable, Sendable {
    public let path: String
    public let line: Int?
    /// A heading in a Markdown document (`guide.md#install`): its preview opens there.
    public let anchor: String?
    /// Relative folder path from a reply link, eligible for one git suffix lookup if `path` answers `not_found`.
    public let fallbackSuffix: String?
    /// A link's path without an extension: tried once as a folder if no file is there.
    public let mayBeFolder: Bool
    public let platform: Device.Platform
    public var name: String { DevicePath.displayName(path, platform: platform) }
    public var directory: String { DevicePath.dirname(path, platform: platform) }

    public init(remotePath: String, line: Int? = nil, anchor: String? = nil, platform: Device.Platform = .linux) {
        path = remotePath
        self.line = line.flatMap { $0 > 0 ? $0 : nil }
        self.anchor = anchor
        fallbackSuffix = nil
        mayBeFolder = false
        self.platform = platform
    }

    /// The file `link` (from ``FileLinks/codePath(_:platform:)`` or ``FileLinks/hrefPath(_:platform:)``) names,
    /// from `base` (a document's folder) or the session folder `root`, or `~/`/`~\` in `home`; nil for none.
    public init?(
        link: String,
        root: String?,
        home: String? = nil,
        base: String? = nil,
        platform: Device.Platform = .linux
    ) {
        guard let target = FileLinks.linkedFile(link, root: root, home: home, base: base, platform: platform),
            !target.path.isEmpty
        else { return nil }
        path = target.path
        line = target.line > 0 ? target.line : nil
        anchor = target.anchor
        fallbackSuffix = FileLinks.suffixPath(link, base: base, platform: platform)
        mayBeFolder = FileLinks.mayBeFolder(target.path, platform: platform)
        self.platform = platform
    }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.path == rhs.path && lhs.line == rhs.line && lhs.anchor == rhs.anchor
            && lhs.fallbackSuffix == rhs.fallbackSuffix && lhs.mayBeFolder == rhs.mayBeFolder
            && DevicePath.isWindows(lhs.platform) == DevicePath.isWindows(rhs.platform)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(path)
        hasher.combine(line)
        hasher.combine(anchor)
        hasher.combine(fallbackSuffix)
        hasher.combine(mayBeFolder)
        hasher.combine(DevicePath.isWindows(platform))
    }

    /// The URL a rewritten reply links a file with: the link as written, carried whole (`cove-file:`).
    public static let scheme = "cove-file"

    /// The link a `cove-file:` URL carries, or nil for any other URL.
    public static func carried(_ url: URL) -> String? {
        guard url.scheme == scheme else { return nil }
        let raw = url.absoluteString.dropFirst(scheme.count + 1)
        return raw.removingPercentEncoding
    }

    /// A `cove-file:` URL carrying `link`.
    public static func url(carrying link: String) -> String {
        "\(scheme):" + (link.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
    }
}

/// Where a link in the conversation or a document leads: a file's page or a folder's “Files” page.
public enum SessionLinkTarget: Hashable, Sendable {
    case file(SessionFileLink)
    case folder(path: String)

    /// What `link` names, from `base` (a document's folder) or the session folder `root`, or `~/`/`~\` in `home`; nil
    /// for none.
    init?(link: String, root: String?, home: String?, base: String?, platform: Device.Platform) {
        if let target = FileLinks.linkedFile(link, root: root, home: home, base: base, platform: platform),
            target.folder
        {
            self = .folder(path: target.path)
        } else if let file = SessionFileLink(link: link, root: root, home: home, base: base, platform: platform) {
            self = .file(file)
        } else {
            return nil
        }
    }
}

public struct SessionFileText: Sendable {
    public private(set) var lines: [String]
    public private(set) var highlightSource: String?

    mutating func append(_ chunk: SessionFileText) {
        if let first = chunk.lines.first { lines[lines.count - 1] += first }
        lines.append(contentsOf: chunk.lines.dropFirst())
        highlightSource = nil
    }

    public init(_ text: String) {
        lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
        highlightSource = text.utf8.count <= MarkdownOutline.maxHighlightBytes ? lines.joined(separator: "\n") : nil
    }

    /// Preserve the original gutter and fall back to plain text if the renderer changed the source.
    public func highlightedLines(_ text: AttributedString) -> [AttributedString]? {
        guard let highlightSource, text.characters.elementsEqual(highlightSource) else { return nil }
        return text.characters.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map {
            AttributedString(text[$0.startIndex..<$0.endIndex])
        }
    }
}

/// What a document reads from beside it (design/files.md §7): a script or style sheet's text, or a picture as data.
public enum RelatedFileKind: Sendable {
    case text, picture
}

extension SessionDetailModel {
    /// The most one file beside a document may weigh.
    public static let relatedMaxBytes = 8 * 1024 * 1024

    /// A file a document uses (a Markdown picture, an HTML page's picture, script or style sheet), named by `url` relative to
    /// the document's folder `base`: read with the session's own file operations, inside the session folder only,
    /// never from the network. A picture comes back as a `data:` URL, a script or style sheet as text; nil for anything else.
    public func relatedFile(_ url: String, base: String, as kind: RelatedFileKind) async -> String? {
        await client.beginTransfer()
        defer { Task { await client.endTransfer() } }
        guard filesOnline, !Task.isCancelled,
            let path = FileLinks.linkedResource(url, root: fileRoot, base: base, platform: devicePlatform),
            let fileTransfer, let ctx = try? await client.fileTransferContext(),
            let download = try? await client.call(
                CoveOps.fsDownload, FsDownloadParams(session: sessionID, path: path)),
            download.size <= Self.relatedMaxBytes, kind == .text || download.mime.hasPrefix("image/"),
            let file = try? await fileTransfer.downloadSessionFile(
                download: download.download, address: ctx.address, bearerToken: ctx.bearerToken,
                pinnedFingerprint: ctx.fingerprint),
            file.data.count == download.size
        else { return nil }
        switch kind {
        case .text: return String(data: file.data, encoding: .utf8)
        case .picture: return "data:\(download.mime);base64,\(file.data.base64EncodedString())"
        }
    }

    func downloadFile(_ link: SessionFileLink) async throws -> AttachmentPreviewFile {
        await client.beginTransfer()
        defer { Task { await client.endTransfer() } }
        guard let fileTransfer, let ctx = try await client.fileTransferContext() else {
            throw FileTransferError.noAddresses
        }
        let download = try await client.call(CoveOps.fsDownload, FsDownloadParams(session: sessionID, path: link.path))
        let file = try await fileTransfer.downloadSessionFile(
            download: download.download, address: ctx.address, bearerToken: ctx.bearerToken,
            pinnedFingerprint: ctx.fingerprint)
        try Task.checkCancellation()
        guard file.data.count == download.size else { throw FileTransferError.decodingFailed }
        return try await AttachmentPreviewFile.make(file.data, name: link.name)
    }
}

extension SessionDetailModel {
    /// The file a tool row names (a read's or write's file, a search hit, a diff's file), at its line: as written
    /// when absolute, else from the session folder or home. Nil while files are out of reach.
    public func toolFile(_ path: String, line: Int?) -> SessionFileLink? {
        guard filesOnline, !path.isEmpty else { return nil }
        if DevicePath.isAbsolute(path, platform: devicePlatform) {
            return SessionFileLink(remotePath: path, line: line, platform: devicePlatform)
        }
        guard
            let target = FileLinks.linkedFile(
                path, root: fileRoot, home: fileHome, platform: devicePlatform), !target.path.isEmpty
        else {
            return nil
        }
        return SessionFileLink(
            remotePath: target.path, line: line ?? (target.line > 0 ? target.line : nil), platform: devicePlatform)
    }

    /// Resolves a tool-row file path, loading the device's home directory first when `path` is home-relative.
    public func resolveToolFile(_ path: String, line: Int?) async -> SessionFileLink? {
        guard filesOnline, !path.isEmpty else { return nil }
        if DevicePath.isHomeRelative(path, platform: devicePlatform) { await loadFileHome() }
        return toolFile(path, line: line)
    }

    public var fileRoot: String? {
        if topicFiles != nil {
            guard let home = fileTopic?.home, home.ready, home.files == sessionID else { return nil }
            return home.path
        }
        if let id = domainModel.sessions[sessionID]?.homeTopic, let home = domainModel.topics[id]?.home,
            home.ready, home.device == fileDeviceID, let path = home.path
        {
            return path
        }
        let session = domainModel.sessions[sessionID]
        if let path = session?.worktree?.path ?? header.worktreePath { return path }
        guard let id = session?.summary.workspace?.id ?? header.workspaceID else { return nil }
        return domainModel.workspaces[id]?.path
            ?? domainModel.worktreeListEntries.first(where: { $0.worktreeID == id })?.path
    }
}

import Foundation

/// A file on the remote session's device, named by a link in a reply or a document (design/files.md §6). Never
/// resolve this path on the phone.
public struct SessionFileLink: Hashable, Sendable {
    public let path: String
    public let line: Int?
    /// A heading in a Markdown document (`guide.md#install`): its preview opens there.
    public let anchor: String?
    public var name: String { (path as NSString).lastPathComponent }

    public init(remotePath: String) {
        path = remotePath
        line = nil
        anchor = nil
    }

    /// The file `link` (from ``FileLinks/codePath(_:)`` or ``FileLinks/hrefPath(_:)``) names, from `base` (a
    /// document's folder) or the session folder `root`, or `~/` in `home`; nil for none (a heading alone included).
    public init?(link: String, root: String?, home: String? = nil, base: String? = nil) {
        guard let target = FileLinks.linkedFile(link, root: root, home: home, base: base), !target.path.isEmpty
        else { return nil }
        path = target.path
        line = target.line > 0 ? target.line : nil
        anchor = target.anchor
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

extension SessionDetailModel {
    func downloadFile(_ link: SessionFileLink) async throws -> AttachmentPreviewFile {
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
    public var fileRoot: String? {
        let session = domainModel.sessions[sessionID]
        if let path = session?.worktree?.path ?? header.worktreePath { return path }
        guard let id = session?.summary.workspace?.id ?? header.workspaceID else { return nil }
        return domainModel.workspaces[id]?.path
            ?? domainModel.worktreeListEntries.first(where: { $0.worktreeID == id })?.path
    }
}

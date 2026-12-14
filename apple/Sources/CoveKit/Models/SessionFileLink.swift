import Foundation

/// A Markdown destination on the remote session's device. Never resolve this path on the phone.
public struct SessionFileLink: Hashable, Sendable {
    public let path: String
    public let line: Int?
    public var name: String { (path as NSString).lastPathComponent }

    public init(remotePath: String) {
        path = remotePath
        line = nil
    }

    /// The same narrow path grammar used for inline code and relative destinations on desktop.
    static func pathToken(_ value: String) -> (path: String, line: Int?)? {
        guard
            let token = value.wholeMatch(
                of: #/((?:~|\.{1,2})?\/?(?:[a-zA-Z0-9_@.-]+\/)+[a-zA-Z0-9_@.-]+\.[a-zA-Z0-9]+)(?::([0-9]+))?/#)
        else { return nil }
        let line = token.2.flatMap { Int($0) }
        return (String(token.1), line.flatMap { $0 > 0 ? $0 : nil })
    }

    public init?(_ url: URL, root: String? = nil, home: String? = nil) {
        if url.scheme == nil {
            guard let token = Self.pathToken(url.relativeString) else { return nil }
            line = token.line
            if token.path.hasPrefix("/") {
                path = token.path
            } else {
                let fromHome = token.path.hasPrefix("~/")
                guard let base = fromHome ? home : root else { return nil }
                let relative = fromHome || token.path.hasPrefix("./") ? String(token.path.dropFirst(2)) : token.path
                path = (base.hasSuffix("/") ? base : base + "/") + relative
            }
            return
        }
        guard url.absoluteString.hasPrefix("file:///"), url.host?.isEmpty != false,
            url.query == nil, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let path = parts.percentEncodedPath.removingPercentEncoding, path.hasPrefix("/"),
            !path.hasPrefix("//"), !path.hasSuffix("/"), !path.contains("\\"),
            !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return nil }
        self.path = path
        let fragment = (url.fragment ?? "").drop(while: { $0 == "L" })
        let value = Int(fragment.prefix(while: \.isNumber)) ?? 0
        line = value > 0 ? value : nil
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

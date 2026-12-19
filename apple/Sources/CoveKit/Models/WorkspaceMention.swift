import Foundation

/// A lookup belongs to one session directory, draft and collapsed UTF-16 caret.
public struct WorkspaceMention: Equatable, Sendable {
    public let query: String
    public let platform: Device.Platform
    fileprivate let root: String
    private let wordRange: Range<String.Index>
    private let utf16Start: Int
    private let source: String

    public init?(draft: String, selection: NSRange, root: String?, platform: Device.Platform = .linux) {
        guard let root, selection.length == 0, let caret = Range(selection, in: draft)?.lowerBound else { return nil }
        let prefix = draft[..<caret]
        let start = prefix.lastIndex(where: \.isWhitespace).map { draft.index(after: $0) } ?? draft.startIndex
        let word = draft[start..<caret]
        guard word.first == "@" else { return nil }
        self.root = root
        self.platform = platform
        source = draft
        query = String(word.dropFirst())
        wordRange = start..<caret
        utf16Start = start.utf16Offset(in: draft)
    }

    public func inserting(_ match: WorkspaceFileMatch, ifCurrent current: Self?) -> (draft: String, caret: NSRange)? {
        guard self == current else { return nil }
        let trailing = match.isDirectory ? (DevicePath.isWindows(platform) ? "\\" : "/") : " "
        let replacement = "@" + match.path + trailing
        return (
            source.replacingCharacters(in: wordRange, with: replacement),
            NSRange(location: utf16Start + replacement.utf16.count, length: 0)
        )
    }

    func matches(in result: FsSearchResult) -> [WorkspaceFileMatch] {
        result.items.compactMap { item in
            guard item.kind == .file || item.kind == .dir,
                let path = SessionPath.relative(item.path, to: root, platform: platform)
            else { return nil }
            return WorkspaceFileMatch(path: path, isDirectory: item.kind == .dir)
        }
    }
}

extension SessionDetailModel {
    /// Results belong to the original query and session directory.
    /// The view cancels obsolete lookups when the caret moves.
    public func searchWorkspaceFiles(for mention: WorkspaceMention) async -> [WorkspaceFileMatch] {
        guard filesOnline, let currentRoot = fileRoot,
            DevicePath.samePath(currentRoot, mention.root, platform: devicePlatform), !Task.isCancelled,
            let result = try? await client.call(
                CoveOps.fsSearch,
                .init(
                    session: sessionID,
                    query: mention.query,
                    limit: domainModel.constants.fsSearchDefaultLimit)),
            !Task.isCancelled, filesOnline, let refreshedRoot = fileRoot,
            DevicePath.samePath(refreshedRoot, mention.root, platform: devicePlatform)
        else { return [] }
        return mention.matches(in: result)
    }
}

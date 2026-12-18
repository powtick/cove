import Foundation
import Observation

/// Decoding never substitutes replacement characters in a file that can be saved. A chunk may
/// split a UTF-8 scalar or the two bytes of a CRLF, so keep the unfinished suffix for the next read.
struct SessionTextChunk: Sendable {
    let source: String
    let text: SessionFileText
    let suffix: Data

    @concurrent static func decode(_ data: Data, eof: Bool, editable: Bool) async throws -> Self {
        let pending = eof ? 0 : unfinishedBytes(in: data)
        let bytes = data.dropLast(pending)
        let source: String
        if editable {
            guard let valid = String(data: bytes, encoding: .utf8) else { throw FileTransferError.decodingFailed }
            source = valid
        } else {
            source = String(decoding: bytes, as: UTF8.self)
        }
        return Self(source: source, text: SessionFileText(source), suffix: data.suffix(pending))
    }

    private static func unfinishedBytes(in data: Data) -> Int {
        if data.last == 13 { return 1 }
        // A partial UTF-8 scalar has at most three bytes, even after malformed input.
        guard let start = data.suffix(3).lastIndex(where: { !UTF8.isContinuation($0) }) else { return 0 }
        let width =
            switch data[start] {
            case 0xC2...0xDF: 2
            case 0xE0...0xEF: 3
            case 0xF0...0xF4: 4
            default: 1
            }
        let count = data.endIndex - start
        return count < width ? count : 0
    }
}

/// One pushed document. Editor text and disk version move together only on an explicit action.
@MainActor
@Observable
public final class SessionFileDocument {
    public enum Failure: Equatable, Sendable {
        case open, download, missing, ambiguous, denied, save, readOnly, tooLarge, writeDenied, offline, exists

        init(_ error: any Error, saving: Bool = false) {
            guard case CoveCallError.rpc(let rpc) = error else {
                self = saving ? .save : .open
                return
            }
            switch rpc.name {
            case CoveErrorName.readOnlyPath.rawValue: self = .readOnly
            case CoveErrorName.fileTooLarge.rawValue: self = .tooLarge
            case CoveErrorName.fileExists.rawValue: self = .exists
            case CoveErrorName.pathDenied.rawValue: self = saving ? .writeDenied : .denied
            case CoveErrorName.notFound.rawValue: self = .missing
            case CoveErrorName.hostUnreachable.rawValue where saving: self = .offline
            default: self = saving ? .save : .open
            }
        }
    }

    public let session: SessionDetailModel
    public private(set) var link: SessionFileLink
    public private(set) var text: SessionFileText?
    public private(set) var binarySize: Int?
    public private(set) var preview: AttachmentPreviewFile?
    public private(set) var loading = false
    public private(set) var saving = false
    private var transfer: Task<AttachmentPreviewFile?, Never>?
    public var downloading: Bool { transfer != nil }
    public private(set) var editing = false
    public private(set) var failure: Failure?
    public private(set) var conflictVersion: String?
    public private(set) var version: String?
    public private(set) var hasMore = false
    public private(set) var changes = FileChanges()
    public var draft = ""

    /// A line number in an agent reply must not turn a preview into an unbounded download.
    private static let linkedPageLimit = 10
    private var original: String?
    public private(set) var loadedBytes = 0
    private var suffix = Data()
    private var generation = 0
    private var diskChanged = false

    public init(session: SessionDetailModel, link: SessionFileLink) {
        self.session = session
        self.link = link
    }

    public var editable: Bool { original != nil && !hasMore }
    public var dirty: Bool { editing && draft != original }
    private var limit: Int { session.domainModel.constants.fsEditMaxBytes }
    public var tooLarge: Bool { editing && draft.utf8.count > limit }
    public var canSave: Bool {
        editing && session.filesOnline && !loading && !saving && !tooLarge && conflictVersion == nil
    }

    public func edit() {
        guard editable, let original, session.filesOnline, !saving, !loading else { return }
        draft = original
        editing = true
        failure = nil
    }

    public func discard() async {
        guard !saving, !loading else { return }
        let refresh = diskChanged || conflictVersion != nil
        closeEditor()
        if refresh { await reload() }
    }

    private func closeEditor() {
        editing = false
        draft = ""
        conflictVersion = nil
        failure = nil
        diskChanged = false
    }

    public func reload(discardingConflict: Bool = false) async {
        if editing && !discardingConflict {
            diskChanged = true
            return
        }
        guard session.filesOnline, !saving, !Task.isCancelled else { return }
        generation += 1
        let request = generation
        let target = version == nil ? link.line : nil
        await loadContent(request, discardingConflict: discardingConflict)
        if let target {
            for _ in 1..<Self.linkedPageLimit {
                guard request == generation, hasMore, (text?.lines.count ?? 0) < target,
                    failure == nil, session.filesOnline, !Task.isCancelled
                else { break }
                await readMore()
            }
        }
        if request == generation && failure == nil { await refreshDiff() }
    }

    private func loadContent(_ request: Int, discardingConflict: Bool) async {
        loading = true
        failure = nil
        defer { if generation == request { loading = false } }
        do {
            guard let page = try await loadFirstPage(request) else { return }
            guard generation == request, session.filesOnline, !Task.isCancelled else { return }
            if page.binary {
                if version != page.version { invalidateDownload() }
                binarySize = page.totalBytes
                text = nil
                original = nil
                hasMore = false
                changes = FileChanges()
            } else if page.version != version || text == nil || discardingConflict {
                let chunk = try await SessionTextChunk.decode(
                    page.contentBase64, eof: page.eof, editable: page.editable)
                guard generation == request, session.filesOnline, !Task.isCancelled else { return }
                binarySize = nil
                invalidateDownload()
                text = chunk.text
                loadedBytes = page.contentBase64.count
                suffix = chunk.suffix
                hasMore = !page.eof
                original = page.editable && page.eof && page.totalBytes <= limit ? chunk.source : nil
                changes = FileChanges()
            }
            version = page.version
            closeEditor()
        } catch {
            if request == generation, session.filesOnline, !Task.isCancelled { failure = Failure(error) }
            return
        }
    }

    private func loadFirstPage(_ request: Int) async throws -> FsReadResult? {
        do {
            return try await read(at: 0)
        } catch {
            guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
            guard version == nil, let suffix = link.fallbackSuffix,
                case CoveCallError.rpc(let rpc) = error, rpc.matches(.notFound)
            else { throw error }
            let match = await resolveFallbackSuffix(suffix)
            guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
            switch match {
            case .one(let resolvedPath):
                link = SessionFileLink(remotePath: resolvedPath, line: link.line, anchor: link.anchor)
                return try await read(at: 0)
            case .several:
                failure = .ambiguous
                return nil
            case .none:
                failure = .missing
                return nil
            }
        }
    }

    private func resolveFallbackSuffix(_ suffix: String) async -> FileLinks.SuffixMatch {
        let searchLimit = session.domainModel.constants.pageMaxLimit
        guard
            let result = try? await session.client.call(
                CoveOps.fsSearch, .init(session: session.sessionID, query: suffix, limit: searchLimit))
        else { return .none }
        let root = session.fileRoot
        let candidates = result.items.compactMap { item -> FileLinks.SearchCandidate? in
            if let root, SessionPath.relative(item.path, to: root) == nil { return nil }
            return FileLinks.SearchCandidate(path: item.path, kind: item.kind.rawValue)
        }
        return FileLinks.pickSuffixMatch(suffix, items: candidates)
    }

    private func read(at offset: Int) async throws -> FsReadResult {
        try await session.client.call(
            CoveOps.fsRead, .init(session: session.sessionID, path: link.path, offset: offset, length: limit))
    }

    public func readMore() async {
        guard hasMore, !loading, session.filesOnline, !Task.isCancelled else { return }
        let request = generation
        loading = true
        failure = nil
        defer { if generation == request { loading = false } }
        do {
            let page = try await read(at: loadedBytes)
            guard request == generation, session.filesOnline, !Task.isCancelled else { return }
            guard page.version == version else {
                await reload()
                return
            }
            guard page.eof || !page.contentBase64.isEmpty else { throw FileTransferError.decodingFailed }
            let chunk = try await SessionTextChunk.decode(
                suffix + page.contentBase64, eof: page.eof, editable: original != nil)
            guard request == generation, session.filesOnline, !Task.isCancelled else { return }
            text?.append(chunk.text)
            loadedBytes += page.contentBase64.count
            suffix = chunk.suffix
            hasMore = !page.eof
        } catch {
            if request == generation, session.filesOnline, !Task.isCancelled { failure = Failure(error) }
        }
    }

    private func invalidateDownload() {
        transfer?.cancel()
        transfer = nil
        preview = nil
    }

    /// Quick Look, Open and Share can join a preview already in flight. Cancelling one consumer
    /// leaves the others alone. Text hand-offs always ask for the complete saved copy, never a draft.
    public func download() async -> AttachmentPreviewFile? {
        guard session.filesOnline, binarySize != nil || text != nil, !Task.isCancelled else { return nil }
        if let preview { return preview }
        let pending: Task<AttachmentPreviewFile?, Never>
        if let transfer {
            pending = transfer
        } else {
            if failure == .download { failure = nil }
            pending = Task { [session, link] in try? await session.downloadFile(link) }
            transfer = pending
        }
        let copy = await pending.value
        if transfer == pending { transfer = nil }
        guard !pending.isCancelled, !Task.isCancelled, session.filesOnline else { return nil }
        if binarySize != nil {
            preview = copy
            if copy == nil { failure = .download }
        }
        return copy
    }

    public func refreshDiff() async {
        guard text != nil, !editing, session.filesOnline, !Task.isCancelled else { return }
        let request = generation
        let result = try? await session.client.call(
            CoveOps.fsGitDiff, .init(session: session.sessionID, path: link.path))
        guard request == generation, !editing, !Task.isCancelled, session.filesOnline else { return }
        if let result { changes = FileChanges(path: link.path, hunks: result.hunks) }
    }

    public func save() async {
        guard canSave, let version else { return }
        await write(base: version)
    }

    public func overwrite() async {
        guard let conflictVersion else { return }
        await write(base: conflictVersion)
    }

    public func saveCopy(word: String) async {
        guard conflictVersion != nil else { return }
        await write(base: nil, copyWord: word)
    }

    nonisolated static func copyPath(_ path: String, word: String, number: Int) -> String {
        let name = SessionPath.name(path)
        let dot = name.lastIndex(of: ".").flatMap { $0 == name.startIndex ? nil : $0 } ?? name.endIndex
        let suffix = number > 1 ? " \(number)" : ""
        return "\(path.dropLast(name.count))\(name[..<dot]) \(word)\(suffix)\(name[dot...])"
    }

    private func write(base: String?, copyWord: String? = nil) async {
        guard editing, !saving, !loading, !tooLarge, session.filesOnline else { return }
        saving = true
        failure = nil
        let source = draft
        var number = 1
        defer { saving = false }
        while session.filesOnline && !Task.isCancelled {
            let path = copyWord.map { Self.copyPath(link.path, word: $0, number: number) } ?? link.path
            do {
                let result = try await session.client.call(
                    CoveOps.fsWrite,
                    .init(
                        requestID: UUIDv7.generate(), session: session.sessionID, path: path,
                        text: source, baseVersion: base))
                generation += 1
                if path != link.path { link = SessionFileLink(remotePath: path) }
                invalidateDownload()
                version = result.version
                text = SessionFileText(source)
                original = source
                changes = FileChanges()
                closeEditor()
                await refreshDiff()
                return
            } catch CoveCallError.rpc(let rpc) where rpc.matches(.fileExists) && copyWord != nil {
                number += 1
            } catch {
                if case CoveCallError.rpc(let rpc) = error, rpc.matches(.fileChanged),
                    let current = rpc.data?.currentVersion, copyWord == nil
                {
                    conflictVersion = current
                } else {
                    failure = Failure(error, saving: true)
                }
                return
            }
        }
    }
}

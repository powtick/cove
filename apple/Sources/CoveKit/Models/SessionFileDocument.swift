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
        case open, download, missing, ambiguous, denied, save, rateLimited, readOnly, tooLarge, writeDenied, offline,
            exists

        init(_ error: any Error, saving: Bool = false) {
            guard case CoveCallError.rpc(let rpc) = error else {
                self = saving ? .save : .open
                return
            }
            switch rpc.name {
            case CoveErrorName.rateLimited.rawValue where saving: self = .rateLimited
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
    /// The folder the link named instead of a file: the page shows it in place of the file.
    public private(set) var folder: SessionDirectory?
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
    public private(set) var readProgress: Double?
    public private(set) var paged = false
    public private(set) var previewSource: String?
    private var nodeLimit: Int?
    private var totalBytes = 0
    private var suffix = Data()
    private var generation = 0
    private var diskChanged = false

    public init(session: SessionDetailModel, link: SessionFileLink) {
        self.session = session
        self.link = link
    }

    public var editable: Bool { original != nil && !hasMore }
    public var dirty: Bool { editing && draft != original }
    private func editLimit(for node: Int?) -> Int {
        min(node ?? .max, session.domainModel.constants.fsEditMaxBytes, SharedConstants.defaults.fsEditMaxBytes)
    }
    private var limit: Int { editLimit(for: nodeLimit) }
    private static let defaultChunkBytes = SharedConstants.defaults.fsChunkBytes ?? 1024 * 1024
    private var chunkSize: Int {
        min(session.domainModel.constants.fsChunkBytes ?? Self.defaultChunkBytes, Self.defaultChunkBytes)
    }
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
        defer {
            if generation == request {
                loading = false
                readProgress = nil
            }
        }
        do {
            guard let page = try await loadFirstPage(request) else { return }
            guard generation == request, session.filesOnline, !Task.isCancelled else { return }
            if page.binary {
                if version != page.version { invalidateDownload() }
                binarySize = page.totalBytes
                paged = false
                previewSource = nil
                text = nil
                original = nil
                hasMore = false
                changes = FileChanges()
            } else {
                let large = page.totalBytes > editLimit(for: page.fsEditMaxBytes)
                if page.version != version || text == nil || discardingConflict || paged != large
                    || editable != (page.editable && !large)
                {
                    guard let bytes = try await content(page, paged: large, request: request) else { return }
                    let chunk = try await SessionTextChunk.decode(
                        bytes, eof: !large || page.eof, editable: page.editable && !large)
                    guard generation == request, session.filesOnline, !Task.isCancelled else { return }
                    binarySize = nil
                    invalidateDownload()
                    text = chunk.text
                    totalBytes = page.totalBytes
                    loadedBytes = bytes.count
                    suffix = chunk.suffix
                    paged = large
                    hasMore = loadedBytes < totalBytes
                    previewSource = large ? nil : chunk.source
                    original = page.editable && !large ? chunk.source : nil
                    changes = FileChanges()
                }
                nodeLimit = page.fsEditMaxBytes
            }
            version = page.version
            closeEditor()
        } catch {
            if request == generation, session.filesOnline, !Task.isCancelled { failure = Failure(error) }
            return
        }
    }

    // Keep the last complete document (and any conflict draft) until every byte of one version has arrived.
    private func content(_ first: FsReadResult, paged: Bool, request: Int) async throws -> Data? {
        var bytes = first.contentBase64
        guard bytes.count <= first.totalBytes, first.eof == (bytes.count == first.totalBytes),
            first.eof || !bytes.isEmpty
        else { throw FileTransferError.decodingFailed }
        if paged || first.eof { return bytes }
        bytes.reserveCapacity(first.totalBytes)
        while bytes.count < first.totalBytes {
            readProgress = Double(bytes.count) / Double(first.totalBytes)
            let page = try await read(at: bytes.count)
            guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
            guard page.version == first.version, page.totalBytes == first.totalBytes, !page.binary,
                page.editable == first.editable, !page.contentBase64.isEmpty,
                page.contentBase64.count <= first.totalBytes - bytes.count,
                page.eof == (bytes.count + page.contentBase64.count == first.totalBytes)
            else { throw FileTransferError.decodingFailed }
            bytes.append(page.contentBase64)
        }
        return bytes
    }

    private func loadFirstPage(_ request: Int) async throws -> FsReadResult? {
        do {
            return try await read(at: 0)
        } catch {
            guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
            guard version == nil, case CoveCallError.rpc(let rpc) = error, rpc.matches(.notFound) else { throw error }
            if link.mayBeFolder {
                let directory = SessionDirectory(session: session, path: link.path)
                await directory.reload()
                guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
                switch directory.failure {
                case nil:
                    folder = directory
                    return nil
                case .missing: break
                case .denied:
                    failure = .denied
                    return nil
                default:
                    failure = .open
                    return nil
                }
            }
            guard let suffix = link.fallbackSuffix else { throw error }
            let match = await resolveFallbackSuffix(suffix)
            guard generation == request, session.filesOnline, !Task.isCancelled else { return nil }
            switch match {
            case .one(let resolvedPath):
                link = SessionFileLink(
                    remotePath: resolvedPath, line: link.line, anchor: link.anchor, platform: session.devicePlatform)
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
        let platform = session.devicePlatform
        let searchLimit = session.domainModel.constants.pageMaxLimit
        guard
            let result = try? await session.client.call(
                CoveOps.fsSearch,
                .init(
                    session: session.sessionID, query: suffix,
                    limit: searchLimit))
        else { return .none }
        let root = session.fileRoot
        let candidates = result.items.compactMap { item -> FileLinks.SearchCandidate? in
            if let root, SessionPath.relative(item.path, to: root, platform: platform) == nil { return nil }
            return FileLinks.SearchCandidate(path: item.path, kind: item.kind.rawValue)
        }
        return FileLinks.pickSuffixMatch(suffix, items: candidates, platform: platform)
    }

    private func read(at offset: Int) async throws -> FsReadResult {
        try await session.client.call(
            CoveOps.fsRead,
            .init(session: session.sessionID, path: link.path, offset: offset, length: min(chunkSize, limit)))
    }

    public func readMore() async {
        guard hasMore, !loading, session.filesOnline, !Task.isCancelled else { return }
        let request = generation
        loading = true
        failure = nil
        defer {
            if generation == request {
                loading = false
                readProgress = nil
            }
        }
        do {
            let page = try await read(at: loadedBytes)
            guard request == generation, session.filesOnline, !Task.isCancelled else { return }
            guard page.version == version else {
                await reload()
                return
            }
            guard !page.binary, page.totalBytes == totalBytes, !page.contentBase64.isEmpty,
                page.contentBase64.count <= totalBytes - loadedBytes,
                page.eof == (loadedBytes + page.contentBase64.count == totalBytes)
            else { throw FileTransferError.decodingFailed }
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
        guard text != nil, !paged, !editing, session.filesOnline, !Task.isCancelled else { return }
        let request = generation
        let result = try? await session.client.call(
            CoveOps.fsGitDiff, .init(session: session.sessionID, path: link.path))
        guard request == generation, !editing, !Task.isCancelled, session.filesOnline else { return }
        guard let result, let text, let version else { return }
        let comparison = await Self.comparison(result, path: link.path, text: text, version: version)
        guard request == generation, !editing, !Task.isCancelled, session.filesOnline else { return }
        changes = comparison
    }

    @concurrent private static func comparison(
        _ result: FsGitDiffResult, path: String, text: SessionFileText, version: String
    ) async -> FileChanges {
        guard result.untrackedVersion == version else { return FileChanges(path: path, hunks: result.hunks) }
        let lines = text.lines.dropLast(text.lines.last == "" ? 1 : 0)
        let hunk = FsGitDiffResult.Hunk(
            oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.count, lines: lines.map { "+" + $0 })
        return FileChanges(path: path, hunks: [hunk])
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

    nonisolated static func copyPath(
        _ path: String, word: String, number: Int, platform: Device.Platform = .linux
    ) -> String {
        let name = DevicePath.displayName(path, platform: platform)
        let dot = name.lastIndex(of: ".").flatMap { $0 == name.startIndex ? nil : $0 } ?? name.endIndex
        let suffix = number > 1 ? " \(number)" : ""
        let copyName = "\(name[..<dot]) \(word)\(suffix)\(name[dot...])"
        let dir = DevicePath.dirname(path, platform: platform)
        return dir.isEmpty ? copyName : DevicePath.join(dir, copyName, platform: platform)
    }

    @concurrent private static func savedText(_ source: String) async -> SessionFileText { SessionFileText(source) }

    private func stage(_ source: String, path: String) async throws -> String? {
        let size = chunkSize
        guard source.utf8.count > size else { return nil }
        let data = Data(source.utf8)
        var upload: String?
        for offset in stride(from: 0, to: data.count, by: size) {
            try Task.checkCancellation()
            let end = min(offset + size, data.count)
            let ack = try await session.client.call(
                CoveOps.fsWriteChunk,
                .init(
                    session: session.sessionID, path: path, upload: upload,
                    totalBytes: data.count, offset: offset, contentBase64: data[offset..<end]))
            guard ack.offset == end, upload == nil || upload == ack.upload else {
                throw FileTransferError.decodingFailed
            }
            upload = ack.upload
        }
        return upload
    }

    private func write(base: String?, copyWord: String? = nil) async {
        guard editing, !saving, !loading, !tooLarge, session.filesOnline else { return }
        let platform = session.devicePlatform
        saving = true
        failure = nil
        let source = draft
        var number = 1
        defer { saving = false }
        while session.filesOnline && !Task.isCancelled {
            let path =
                copyWord.map { Self.copyPath(link.path, word: $0, number: number, platform: platform) } ?? link.path
            do {
                let upload = try await stage(source, path: path)
                try Task.checkCancellation()
                let result = try await session.client.call(
                    CoveOps.fsWrite,
                    .init(
                        requestID: UUIDv7.generate(), session: session.sessionID, path: path,
                        text: upload == nil ? source : nil, upload: upload, baseVersion: base))
                generation += 1
                if !DevicePath.samePath(path, link.path, platform: platform) {
                    link = SessionFileLink(remotePath: path, platform: platform)
                }
                invalidateDownload()
                version = result.version
                text = await Self.savedText(source)
                previewSource = source
                loadedBytes = source.utf8.count
                totalBytes = loadedBytes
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

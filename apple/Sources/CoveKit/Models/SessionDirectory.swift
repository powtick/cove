import Foundation
import Observation

/// Names on the remote device. Do not standardize paths or resolve symlinks on iOS.
public enum SessionPath {
    public static func relative(_ path: String, to root: String) -> String? {
        let prefix = root.hasSuffix("/") ? root : root + "/"
        guard path.hasPrefix(prefix), path.count > prefix.count else { return nil }
        return String(path.dropFirst(prefix.count))
    }

    public static func name(_ path: String) -> String {
        path.split(separator: "/").last.map(String.init) ?? "/"
    }
}

public struct SessionFileRow: Identifiable, Hashable, Sendable {
    public var id: String { path }
    public let name: String
    public let path: String
    public let directory: Bool
    public let git: FsListResult.ItemResult.Git?
    public let hasChanges: Bool
    let regular: Bool

    init(_ entry: FsListResult.ItemResult) {
        name = entry.name
        path = entry.path
        directory = entry.kind == .dir
        regular = entry.kind == .file
        git = entry.git
        hasChanges = entry.hasChanges == true
    }

    init(_ change: FsGitStatusResult.ItemResult, root: String) {
        name = SessionPath.relative(change.path, to: root) ?? change.path
        path = change.path
        directory = false
        regular = true
        git = .init(rawValue: change.status.rawValue)
        hasChanges = false
    }
}

extension DomainModel {
    func finishFileWatches() {
        for watch in fileWatches.values { watch.finish() }
        fileWatches.removeAll()
    }
}

extension SessionDetailModel {
    public var filesOnline: Bool {
        let session = domainModel.sessions[sessionID]
        let device = domainModel.devices[session?.device ?? header.deviceID]
        return domainModel.isReachable && (device?.nodeOnline ?? header.deviceOnline)
            && session?.archivedAt == nil && !header.isArchived
    }

    public var fileSessionWorking: Bool {
        guard let session = domainModel.sessions[sessionID] else { return header.isWorking }
        return session.summary.state.activity.normalized == .working
    }

    /// A visible page owns one watch. The stream coalesces bursts while the page is reloading.
    public func watchFile(_ path: String, changed: @MainActor () async -> Void) async {
        guard filesOnline, !Task.isCancelled,
            let result = try? await client.call(CoveOps.fsWatch, .init(session: sessionID, path: path))
        else { return }
        let stream = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        domainModel.fileWatches[result.watch] = stream.continuation
        for await _ in stream.stream where filesOnline && !Task.isCancelled {
            await changed()
        }
        guard domainModel.fileWatches.removeValue(forKey: result.watch) != nil, domainModel.isReachable else { return }
        _ = try? await client.call(CoveOps.fsUnwatch, .init(watch: result.watch))
    }

    private func loadFileHome() async {
        if fileHome == nil, filesOnline {
            let home = try? await client.call(CoveOps.fsBrowse, .init(device: header.deviceID, limit: 1))
            fileHome = home?.path
        }
    }

    /// The file a link in a reply names (`base`: the folder of the document it is in).
    public func replyFile(_ link: String, base: String? = nil) async -> SessionFileLink? {
        guard filesOnline else { return nil }
        if link.hasPrefix("~/") { await loadFileHome() }
        return SessionFileLink(link: link, root: fileRoot, home: fileHome, base: base)
    }

    func prepareDirectory() async {
        await loadFileHome()
        if fileRepository == nil, filesOnline, !Task.isCancelled {
            do {
                _ = try await client.call(CoveOps.fsGitStatus, .init(session: sessionID, limit: 1))
                fileRepository = true
            } catch CoveCallError.rpc(let rpc) where rpc.matches(.notARepo) {
                fileRepository = false
            } catch {}
        }
    }
}

/// A single navigation level. Reload as many pages as were visible, keeping stable path IDs.
@MainActor
@Observable
public final class SessionDirectory: Hashable {
    public nonisolated static func == (lhs: SessionDirectory, rhs: SessionDirectory) -> Bool { lhs === rhs }
    public nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }

    public let session: SessionDetailModel
    public let path: String
    public private(set) var rows: [SessionFileRow] = []
    public private(set) var onlyChanged = false
    public private(set) var loading = false
    public private(set) var opening = false
    public private(set) var failure: Failure?
    public private(set) var trashing: String?
    private var next: String?
    private var pages = 0
    private var appeared = false
    private var denied: Set<String> = []
    private var generation = 0
    public enum Failure: Sendable { case load, denied, trash }

    public init(session: SessionDetailModel, path: String) {
        self.session = session
        self.path = path
    }

    public var hasNext: Bool { next != nil }
    public var title: String { SessionPath.name(path) }
    public var showsFilter: Bool { session.fileRepository == true }

    public func canOpen(_ row: SessionFileRow) -> Bool {
        session.filesOnline && row.git != .d && !denied.contains(row.path) && trashing != row.path
    }

    public func locked(_ row: SessionFileRow) -> Bool { denied.contains(row.path) }

    public func canTrash(_ row: SessionFileRow) -> Bool {
        guard let home = session.fileHome, row.regular, trashing == nil, canOpen(row) else { return false }
        return SessionPath.relative(row.path, to: home) != nil
    }

    public func toggleFilter() async {
        guard showsFilter, session.filesOnline else { return }
        onlyChanged.toggle()
        rows = []
        next = nil
        pages = 0
        await reload()
    }

    /// Load the first page before pushing, so refusal leaves the user on the parent with a lock.
    public func open(_ child: SessionFileRow) async -> SessionDirectory? {
        guard child.directory, canOpen(child), !opening, SessionPath.relative(child.path, to: path) == child.name else {
            return nil
        }
        opening = true
        defer { opening = false }
        let folder = SessionDirectory(session: session, path: child.path)
        await folder.reload()
        guard session.filesOnline, !Task.isCancelled else { return nil }
        if folder.failure == .denied {
            denied.insert(child.path)
            return nil
        }
        return folder
    }

    public func trash(_ row: SessionFileRow) async {
        guard canTrash(row), rows.contains(row) else { return }
        trashing = row.path
        defer { trashing = nil }
        do {
            _ = try await session.client.call(CoveOps.fsTrash, .init(session: session.sessionID, path: row.path))
            await reload()
        } catch {
            if session.filesOnline { failure = .trash }
        }
    }

    public func reload(more: Bool = false) async {
        guard session.filesOnline, !Task.isCancelled, !more || (hasNext && !loading) else { return }
        generation += 1
        let request = generation
        loading = true
        failure = nil
        defer { if generation == request { loading = false } }
        var cursor = more ? next : nil
        var result = more ? rows : []
        var count = more ? pages : 0
        let target = more ? pages + 1 : max(1, pages)
        do {
            repeat {
                let page = try await fetch(after: cursor)
                guard request == generation, session.filesOnline, !Task.isCancelled else { return }
                result += page.rows
                count += 1
                cursor = page.next
            } while cursor != nil && count < target
            rows = result.filter { $0.name != ".git" }.sorted {
                if $0.directory != $1.directory { return $0.directory }
                return $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
            pages = count
            next = cursor
        } catch {
            guard generation == request, session.filesOnline, !Task.isCancelled else { return }
            if case CoveCallError.rpc(let rpc) = error, rpc.matches(.pathDenied) {
                failure = .denied
            } else {
                failure = .load
            }
        }
    }

    private func fetch(after cursor: String?) async throws -> (rows: [SessionFileRow], next: String?) {
        if onlyChanged, let root = session.fileRoot {
            let result = try await session.client.call(
                CoveOps.fsGitStatus, .init(session: session.sessionID, after: cursor))
            return (result.items.map { SessionFileRow($0, root: root) }, result.next)
        }
        let result = try await session.client.call(
            CoveOps.fsList, .init(session: session.sessionID, path: path, after: cursor))
        return (result.items.map(SessionFileRow.init), result.next)
    }

    public func appear() async {
        guard session.filesOnline else { return }
        await session.prepareDirectory()
        if appeared || (pages == 0 && failure == nil) { await reload() }
        appeared = true
    }
}

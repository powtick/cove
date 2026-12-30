import Foundation
import Observation

/// Names on the remote device. Do not standardize paths or resolve symlinks on iOS.
public enum SessionPath {
    public static func relative(_ path: String, to root: String, platform: Device.Platform = .linux) -> String? {
        guard let rel = DevicePath.displayRelative(path, to: root, platform: platform), !rel.isEmpty else {
            return nil
        }
        return rel
    }

    public static func name(_ path: String, platform: Device.Platform = .linux) -> String {
        guard !path.isEmpty else { return "/" }
        return DevicePath.displayName(path, platform: platform)
    }

    public static func parent(_ path: String, platform: Device.Platform = .linux) -> String? {
        DevicePath.parent(path, platform: platform)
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

    init(_ change: FsGitStatusResult.ItemResult, root: String, platform: Device.Platform = .linux) {
        name = SessionPath.relative(change.path, to: root, platform: platform) ?? change.path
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
    var fileTopic: SessionTopic? { topicFiles.flatMap { domainModel.topics[$0.topicID] } }

    var fileDeviceID: String { fileTopic?.home?.device ?? domainModel.sessions[sessionID]?.device ?? header.deviceID }

    public var filesOnline: Bool {
        if topicFiles != nil {
            guard let home = fileTopic?.home, home.ready, home.files == sessionID else { return false }
            return domainModel.isReachable && domainModel.devices[home.device]?.nodeOnline == true
        }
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

    func loadFileHome() async {
        if fileHome == nil, filesOnline {
            let home = try? await client.call(CoveOps.fsBrowse, .init(device: fileDeviceID, limit: 1))
            fileHome = home?.path
        }
    }

    /// The file or folder a link in a reply names (`base`: the folder of the document it is in).
    public func linkTarget(_ link: String, base: String? = nil) async -> SessionLinkTarget? {
        guard filesOnline else { return nil }
        if DevicePath.isHomeRelative(link, platform: devicePlatform) { await loadFileHome() }
        return SessionLinkTarget(link: link, root: fileRoot, home: fileHome, base: base, platform: devicePlatform)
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

/// A single navigation level: the session folder, one below it, or a folder a link named, which is a first level of its
/// own. Nothing here leads to a parent. Reload as many pages as were visible, keeping stable path IDs.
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
    /// The folder as the device lists it. A link may name it through a symbolic link (macOS's `/tmp`).
    private var listed: String
    public enum Failure: Sendable { case load, missing, denied, trash }

    public init(session: SessionDetailModel, path: String) {
        self.session = session
        self.path = path
        listed = path
    }

    private var platform: Device.Platform { session.devicePlatform }

    public var hasNext: Bool { next != nil }
    public var title: String {
        if path == session.fileRoot {
            if let topic = session.fileTopic { return topic.name }
            if let id = session.domainModel.sessions[session.sessionID]?.homeTopic,
                let topic = session.domainModel.topics[id]
            {
                return topic.name
            }
        }
        return SessionPath.name(path, platform: platform)
    }
    /// `fs/git_status` only knows the session's repository, so a folder outside the session folder has no filter. Nor has
    /// one that couldn't be read, unless the filter is on: it can always be turned off.
    public var showsFilter: Bool {
        let isUnread = failure != nil && failure != .trash
        guard let root = session.fileRoot, onlyChanged || !isUnread else { return false }
        return session.fileRepository == true
            && [path, listed].contains { DevicePath.isWithin($0, root: root, platform: platform) }
    }

    public func canOpen(_ row: SessionFileRow) -> Bool {
        let key = DevicePath.comparisonKey(row.path, platform: platform)
        let isTrashing = trashing.map { DevicePath.samePath($0, row.path, platform: platform) } == true
        return session.filesOnline && row.git != .d && !denied.contains(key) && !isTrashing
    }

    public func locked(_ row: SessionFileRow) -> Bool {
        denied.contains(DevicePath.comparisonKey(row.path, platform: platform))
    }

    public func canTrash(_ row: SessionFileRow) -> Bool {
        guard let home = session.fileHome, row.regular, trashing == nil, canOpen(row) else { return false }
        return SessionPath.relative(row.path, to: home, platform: platform) != nil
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
        guard child.directory, canOpen(child), !opening,
            let rel = SessionPath.relative(child.path, to: listed, platform: platform),
            DevicePath.sameName(rel, child.name, platform: platform)
        else {
            return nil
        }
        opening = true
        defer { opening = false }
        let folder = SessionDirectory(session: session, path: child.path)
        await folder.reload()
        guard session.filesOnline, !Task.isCancelled else { return nil }
        if folder.failure == .denied {
            denied.insert(DevicePath.comparisonKey(child.path, platform: platform))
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
            switch error {
            case CoveCallError.rpc(let rpc) where rpc.matches(.pathDenied): failure = .denied
            case CoveCallError.rpc(let rpc) where rpc.matches(.notFound): failure = .missing
            default: failure = .load
            }
        }
    }

    private func fetch(after cursor: String?) async throws -> (rows: [SessionFileRow], next: String?) {
        if onlyChanged, let root = session.fileRoot {
            let result = try await session.client.call(
                CoveOps.fsGitStatus, .init(session: session.sessionID, after: cursor))
            return (result.items.map { SessionFileRow($0, root: root, platform: platform) }, result.next)
        }
        let result = try await session.client.call(
            CoveOps.fsList, .init(session: session.sessionID, path: path, after: cursor))
        if let first = result.items.first, let parent = SessionPath.parent(first.path, platform: platform) {
            listed = parent
        }
        return (result.items.map(SessionFileRow.init), result.next)
    }

    public func appear() async {
        guard session.filesOnline else { return }
        await session.prepareDirectory()
        if appeared || (pages == 0 && failure == nil) { await reload() }
        appeared = true
    }
}

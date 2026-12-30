import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite @MainActor
struct SessionDirectoryTests {
    private let stamp = Timestamp(rawValue: "2026-01-01T00:00:00Z")

    @Test func sessionPathsRespectRootAndWholeSegments() {
        #expect(SessionPath.name("/") == "/")
        #expect(SessionPath.relative("/home/user2/x", to: "/home/user") == nil)
        #expect(SessionPath.relative("/home/user/x", to: "/home/user/") == "x")
        #expect(SessionPath.relative("/src/app", to: "/") == "src/app")
    }

    @Test func pagedDirectoryLocksDeniedChildrenAndShowsOnlyGitChanges() async throws {
        let h = try await MenuHarness.connected()
        let path = try #require(h.detail.fileRoot)
        let folder = SessionDirectory(session: h.detail, path: path)
        #expect(folder.title == SessionPath.name(path))
        let parent = SessionFileRow(.init(name: "..", path: "/", kind: .dir, mtime: stamp))
        #expect(await folder.open(parent) == nil)
        #expect(await h.server.calls[CoveOps.fsList.name] == nil)
        let external = try #require(SessionFileLink(link: "/etc/hosts", root: path))
        #expect(external.path == "/etc/hosts")
        let file = FsListResult.ItemResult(name: "a", path: path + "/a", kind: .file, mtime: stamp, git: .m)
        let sub = FsListResult.ItemResult(name: "sub", path: path + "/sub", kind: .dir, mtime: stamp, hasChanges: true)
        let git = FsListResult.ItemResult(name: ".git", path: path + "/.git", kind: .dir, mtime: stamp)
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: path))
        try await h.server.reply(CoveOps.fsGitStatus.name, with: FsGitStatusResult(items: []))
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: [file, git], next: "p2"))
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: [sub]))
        await folder.appear()
        #expect(folder.rows.map(\.name) == ["a"] && folder.hasNext)
        await folder.reload(more: true)
        #expect(folder.rows.map(\.name) == ["sub", "a"] && !folder.hasNext)
        #expect(folder.rows.first?.hasChanges == true)
        #expect(folder.showsFilter)
        let directory = try #require(folder.rows.first)
        await h.server.reject(CoveOps.fsList.name, name: "path_denied")
        let denied = await folder.open(directory)
        #expect(denied == nil && folder.locked(directory))
        #expect(!folder.canOpen(directory) && !folder.canTrash(directory))
        try await h.server.reply(
            CoveOps.fsGitStatus.name,
            with: FsGitStatusResult(items: [
                .init(path: path + "/sub/a", status: .d), .init(path: path + "/b", status: .u),
            ]))
        await folder.toggleFilter()
        #expect(folder.rows.map(\.name) == ["b", "sub/a"])
        let deleted = try #require(folder.rows.last)
        #expect(!folder.canOpen(deleted) && !folder.canTrash(deleted))
        let live = try #require(folder.rows.first)
        #expect(folder.canTrash(live))
        let outside = SessionFileRow(.init(name: "x", path: path + "2/x", kind: .file, mtime: stamp))
        #expect(!folder.canTrash(outside))
        try await h.server.reply(CoveOps.fsTrash.name, with: Empty())
        try await h.server.reply(CoveOps.fsGitStatus.name, with: FsGitStatusResult(items: []))
        await folder.trash(live)
        #expect(folder.rows.isEmpty)
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsTrash.name]?.first?["path"]?.stringValue == path + "/b")
        #expect(calls[CoveOps.fsList.name]?[1]["after"]?.stringValue == "p2")
    }

    @Test func aFolderLinkOutsideTheSessionIsAFirstLevelWithoutAFilter() async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: "/home"))
        #expect(await h.detail.linkTarget("~/shots/") == .folder(path: "/home/shots"))
        #expect(await h.detail.linkTarget("docs/architecture/") == .folder(path: root + "/docs/architecture"))
        #expect(await h.detail.linkTarget("../", base: root + "/docs") == .folder(path: root))
        #expect(await h.detail.linkTarget("../") == nil)

        // The device lists it under its real path; its own folders still open from it, and nothing lists its parent.
        let folder = SessionDirectory(session: h.detail, path: "/home/shots")
        #expect(folder.title == "shots")
        try await h.server.reply(CoveOps.fsGitStatus.name, with: FsGitStatusResult(items: []))
        try await h.server.reply(
            CoveOps.fsList.name,
            with: FsListResult(items: [
                .init(name: "a.png", path: "/home/real/a.png", kind: .file, mtime: stamp),
                .init(name: "dark", path: "/home/real/dark", kind: .dir, mtime: stamp),
            ]))
        await folder.appear()
        #expect(folder.rows.map(\.name) == ["dark", "a.png"] && folder.failure == nil)
        #expect(h.detail.fileRepository == true && !folder.showsFilter)
        await folder.toggleFilter()
        #expect(!folder.onlyChanged)
        let file = try #require(folder.rows.last)
        #expect(folder.canTrash(file))
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: []))
        let subfolder = try #require(folder.rows.first)
        let dark = try #require(await folder.open(subfolder))
        #expect(dark.path == "/home/real/dark" && !dark.showsFilter)
        let listed = await h.server.calls[CoveOps.fsList.name]?.compactMap { $0["path"]?.stringValue }
        #expect(listed == ["/home/shots", "/home/real/dark"])
        #expect(SessionDirectory(session: h.detail, path: root + "/docs").showsFilter)
    }

    @Test(arguments: [("not_found", SessionDirectory.Failure.missing), ("path_denied", .denied), ("internal", .load)])
    func aFolderThatCannotOpenSaysWhy(name: String, failure: SessionDirectory.Failure) async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: "/home"))
        try await h.server.reply(CoveOps.fsGitStatus.name, with: FsGitStatusResult(items: []))
        let folder = SessionDirectory(session: h.detail, path: root + "/gone")
        await h.server.reject(CoveOps.fsList.name, name: name)
        await folder.appear()
        #expect(folder.failure == failure && folder.rows.isEmpty)

        // The changes of the whole repository would take the reason's place.
        #expect(h.detail.fileRepository == true && !folder.showsFilter)
        await folder.toggleFilter()
        #expect(!folder.onlyChanged && folder.failure == failure)

        // One that was on when a read failed can be turned off.
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: []))
        await folder.reload()
        await h.server.reject(CoveOps.fsGitStatus.name, name: name)
        await folder.toggleFilter()
        #expect(folder.onlyChanged && folder.failure == failure && folder.showsFilter)
    }

    @Test func plainFolderAndOfflineSessionCannotStartFileActions() async throws {
        let h = try await MenuHarness.connected()
        let folder = SessionDirectory(session: h.detail, path: "/src")
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: "/home"))
        await h.server.reject(CoveOps.fsGitStatus.name, name: "not_a_repo")
        try await h.server.reply(
            CoveOps.fsList.name,
            with: FsListResult(items: [
                .init(name: "a", path: "/src/a", kind: .file, mtime: stamp)
            ]))
        await folder.appear()
        let row = try #require(folder.rows.first)
        #expect(folder.canOpen(row) && !folder.showsFilter && !folder.canTrash(row))
        h.domain.apply(.stateChanged(.disconnected))
        await folder.trash(row)
        await folder.reload()
        #expect(folder.rows == [row] && !folder.canOpen(row))
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsList.name]?.count == 1 && calls[CoveOps.fsTrash.name] == nil)
    }

    @Test func changesRouteToTheVisibleWatchAndReleaseOnPop() async throws {
        let h = try await MenuHarness.connected()
        try await h.server.reply(CoveOps.fsWatch.name, with: FsWatchResult(watch: "w"))
        try await h.server.reply(CoveOps.fsUnwatch.name, with: Empty())
        var updates = 0
        func visiblePage() -> Task<Void, Never> {
            Task { await h.detail.watchFile("/path") { updates += 1 } }
        }
        try await h.server.reply(CoveOps.fsWatch.name, with: FsWatchResult(watch: "next"))
        let first = visiblePage()
        while h.domain.fileWatches["w"] == nil {
            try Task.checkCancellation()
            await Task.yield()
        }
        h.domain.apply(.stateChanged(.connecting(address: "lan", attempt: 1)))
        await first.value
        #expect(!h.detail.filesOnline && h.domain.fileWatches.isEmpty)
        h.domain.apply(.stateChanged(.connected))
        // A visible page starts a task again when filesOnline changes.
        let task = visiblePage()
        while h.domain.fileWatches["next"] == nil {
            try Task.checkCancellation()
            await Task.yield()
        }
        h.domain.apply(.fsChanged(.init(watch: "w", paths: ["/path"])))
        h.domain.apply(.fsChanged(.init(watch: "next", paths: ["/path"])))
        while updates == 0 {
            try Task.checkCancellation()
            await Task.yield()
        }
        task.cancel()
        await task.value
        #expect(updates == 1 && h.domain.fileWatches.isEmpty)
        let calls = await h.server.calls
        #expect(calls[CoveOps.fsWatch.name]?.count == 2)
        #expect(calls[CoveOps.fsUnwatch.name]?.first?["watch"]?.stringValue == "next")
    }
}

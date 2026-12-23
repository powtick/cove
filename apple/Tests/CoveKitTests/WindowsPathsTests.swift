import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite struct WindowsPathRulesTests {
    private static func fixture(_ name: String) throws -> [String: Any] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("design/fixtures/\(name).json"))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private static func platform(_ raw: String) -> Device.Platform {
        raw == "win32" || raw == "windows" ? .windows : Device.Platform(rawValue: raw)
    }

    @Test func devicePathMatchesSharedPathFormsFixture() throws {
        let table = try Self.fixture("path-forms")

        for entry in try #require(table["absolute"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let path = try #require(entry["path"] as? String)
            let expected = try #require(entry["expected"] as? Bool)
            #expect(DevicePath.isAbsolute(path, platform: p) == expected, "\(p) \(path)")
        }

        for entry in try #require(table["samePath"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let a = try #require(entry["a"] as? String)
            let b = try #require(entry["b"] as? String)
            let expected = try #require(entry["expected"] as? Bool)
            #expect(DevicePath.samePath(a, b, platform: p) == expected, "\(p) \(a) vs \(b)")
        }

        for entry in try #require(table["within"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let candidate = try #require(entry["candidate"] as? String)
            let root = try #require(entry["root"] as? String)
            let expected = try #require(entry["expected"] as? Bool)
            #expect(DevicePath.isWithin(candidate, root: root, platform: p) == expected, "\(p) \(candidate) in \(root)")
        }

        for entry in try #require(table["relative"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let root = try #require(entry["root"] as? String)
            let target = try #require(entry["target"] as? String)
            let expected = entry["expected"] as? String
            #expect(DevicePath.relative(target, to: root, platform: p) == expected, "\(p) \(target) from \(root)")
        }

        for entry in try #require(table["join"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let base = try #require(entry["base"] as? String)
            let names = try #require(entry["names"] as? [String])
            let expected = try #require(entry["expected"] as? String)
            #expect(DevicePath.join(base, names, platform: p) == expected, "\(p) \(base) + \(names)")
        }

        for entry in try #require(table["parts"] as? [[String: Any]]) {
            let p = Self.platform(try #require(entry["platform"] as? String))
            let path = try #require(entry["path"] as? String)
            #expect(DevicePath.basename(path, platform: p) == entry["basename"] as? String, "basename \(p) \(path)")
            #expect(
                DevicePath.displayName(path, platform: p) == entry["displayName"] as? String,
                "displayName \(p) \(path)")
            #expect(DevicePath.dirname(path, platform: p) == entry["dirname"] as? String, "dirname \(p) \(path)")
            #expect(DevicePath.parent(path, platform: p) == entry["parent"] as? String, "parent \(p) \(path)")
        }

        #expect(DevicePath.sameName("Src", "src", platform: .windows))
        #expect(!DevicePath.sameName("Src", "src", platform: .linux))
        #expect(DevicePath.isHomeRelative(#"~\notes.md"#, platform: .windows))
        #expect(!DevicePath.isHomeRelative(#"~\notes.md"#, platform: .linux))
    }

    @Test func windowsFileLinksMatchSharedFixtureAndPreservePosixInvariance() throws {
        let win = try #require(try Self.fixture("file-links")["windows"] as? [String: Any])

        let code = try #require(win["code"] as? [String: [String]])
        for text in code["yes"] ?? [] {
            #expect(FileLinks.codePath(text, platform: .windows) == text, "win code yes: \(text)")
        }
        for text in code["no"] ?? [] {
            #expect(FileLinks.codePath(text, platform: .windows) == nil, "win code no: \(text)")
        }
        // POSIX invariance: Windows drive/backslash spans stay plain code on macOS/Linux.
        #expect(FileLinks.codePath(#"C:\Users\mira\notes.md"#, platform: .macos) == nil)
        #expect(FileLinks.codePath(#"src\retry.ts:12"#, platform: .linux) == nil)

        for pair in try #require(win["hrefs"] as? [[Any]]) {
            let href = pair[0] as? String ?? ""
            #expect(FileLinks.hrefPath(href, platform: .windows) == pair[1] as? String, "win href: \(href)")
        }
        #expect(FileLinks.hrefPath(#"C:\Users\mira\a.md"#, platform: .macos) == nil)

        for entry in try #require(win["resolve"] as? [[String: Any]]) {
            let link = entry["link"] as? String ?? ""
            let got = FileLinks.linkedFile(
                link, root: entry["root"] as? String, home: entry["home"] as? String,
                base: entry["base"] as? String, platform: .windows)
            if let path = entry["path"] as? String {
                #expect(got?.path == path, "win resolve path: \(link)")
                #expect(got?.line == (entry["line"] as? Int ?? 0), "win resolve line: \(link)")
                #expect(got?.anchor == entry["anchor"] as? String, "win resolve anchor: \(link)")
                #expect(got?.folder == entry["folder"] as? Bool ?? false, "win resolve folder: \(link)")
            } else {
                #expect(got == nil, "win resolve nil: \(link)")
            }
        }

        for entry in try #require(win["resources"] as? [[String: Any]]) {
            let url = try #require(entry["url"] as? String)
            let got = FileLinks.linkedResource(
                url, root: entry["root"] as? String, base: entry["base"] as? String ?? "", platform: .windows)
            #expect(got == entry["path"] as? String, "win resource: \(url)")
        }

        for entry in try #require(win["suffixPaths"] as? [[String: Any]]) {
            let link = try #require(entry["link"] as? String)
            #expect(
                FileLinks.suffixPath(link, base: entry["base"] as? String, platform: .windows)
                    == entry["path"] as? String,
                "win suffixPath: \(link)")
        }

        for entry in try #require(win["suffixMatches"] as? [[String: Any]]) {
            let path = try #require(entry["path"] as? String)
            let rawItems = try #require(entry["items"] as? [[String: String]])
            let items = rawItems.map { FileLinks.SearchCandidate(path: $0["path"] ?? "", kind: $0["kind"] ?? "") }
            let kind = try #require(entry["kind"] as? String)
            let expected: FileLinks.SuffixMatch =
                switch kind {
                case "one": .one(try #require(entry["match"] as? String))
                case "several": .several
                default: .none
                }
            #expect(FileLinks.pickSuffixMatch(path, items: items, platform: .windows) == expected, "win match: \(path)")
        }
    }

    @Test func windowsFileKindsAndCopyPathsHandleBackslashesWithoutBreakingPosix() {
        #expect(
            FileKind.of(#"C:\work\Dockerfile"#, platform: .windows) == FileKind(view: .text, language: "dockerfile"))
        #expect(FileKind.of(#"C:\dir.v1\README"#, platform: .windows) == FileKind(view: .text, language: nil))
        #expect(FileKind.of(#"C:\work\.env.local"#, platform: .windows) == FileKind(view: .text, language: "shell"))
        #expect(!FileKind.mayOpen(#"C:\work\run.ps1"#, platform: .windows))
        #expect(FileKind.mayOpen(#"C:\work\report.pdf"#, platform: .windows))
        #expect(FileKind.of(#"a\Dockerfile"#, platform: .linux) == FileKind(view: .text, language: nil))

        #expect(
            SessionFileDocument.copyPath(#"C:\work\retry.ts"#, word: "copy", number: 1, platform: .windows)
                == #"C:\work\retry copy.ts"#)
        #expect(
            SessionFileDocument.copyPath(#"C:\work\retry.ts"#, word: "copy", number: 2, platform: .windows)
                == #"C:\work\retry copy 2.ts"#)
        #expect(
            SessionFileDocument.copyPath(#"C:\dir.v1\README"#, word: "copy", number: 1, platform: .windows)
                == #"C:\dir.v1\README copy"#)
        #expect(
            SessionFileDocument.copyPath(#"C:\work\.env"#, word: "copy", number: 1, platform: .windows)
                == #"C:\work\.env copy"#)
    }

    @Test func attachmentPreviewSanitizesWindowsSeparators() async throws {
        let preview = try await AttachmentPreviewFile.make(Data("hi".utf8), name: #"C:\Users\mira\report.pdf"#)
        #expect(preview.url.lastPathComponent == "report.pdf")
        let traversal = try await AttachmentPreviewFile.make(Data("hi".utf8), name: #"..\..\note.txt"#)
        #expect(traversal.url.lastPathComponent == "note.txt")
        let empty = try await AttachmentPreviewFile.make(Data("hi".utf8), name: #"\\"#)
        #expect(empty.url.lastPathComponent == "attachment")
    }

    @Test func markdownOutlineRewritesWindowsPathsOnlyOnWindows() {
        let md =
            #"Check `C:\Users\mira\code\harbor\README.md`, `src\retry.ts:12`, [raw](C:\Users\mira\a.md), and [doc](file:///C:/Users/mira/a.md)."#
        let win = MarkdownOutline.displaySource(md, streaming: false, filesEnabled: true, platform: .windows)
        #expect(win.contains(SessionFileLink.url(carrying: #"C:\Users\mira\code\harbor\README.md"#)))
        #expect(win.contains(SessionFileLink.url(carrying: #"src\retry.ts:12"#)))
        #expect(win.contains(SessionFileLink.url(carrying: #"C:\Users\mira\a.md"#)))

        let mac = MarkdownOutline.displaySource(md, streaming: false, filesEnabled: true, platform: .macos)
        #expect(!mac.contains(SessionFileLink.url(carrying: #"C:\Users\mira\code\harbor\README.md"#)))
        #expect(!mac.contains(SessionFileLink.url(carrying: #"src\retry.ts:12"#)))
        #expect(!mac.contains(SessionFileLink.url(carrying: #"C:\Users\mira\a.md"#)))
        #expect(mac.contains(SessionFileLink.url(carrying: "/C:/Users/mira/a.md")))

        let picsWin = MarkdownOutline.relativePictures(#"![a](img\shot.png) ![b](C:\abs.png)"#, platform: .windows)
        #expect(picsWin.urls == [#"img\shot.png"#])
        let picsMac = MarkdownOutline.relativePictures(#"![a](img\shot.png)"#, platform: .macos)
        #expect(picsMac.urls.isEmpty)
    }

    @Test func newSessionRulesAndWorktreeFormUseDevicePlatform() {
        let project = NewSessionProject(
            id: "ws-win",
            deviceID: "dev-win",
            name: "harbor",
            path: #"C:\Users\mira\code\harbor"#,
            isGit: true,
            worktreesDir: #"C:\Users\mira\.cove\worktrees\harbor"#,
            checkouts: [
                NewSessionCheckout(
                    id: "wt-main", name: "harbor", branch: "main",
                    path: #"C:\Users\mira\code\harbor"#, isMain: true, running: false),
                NewSessionCheckout(
                    id: "wt-fix", name: "Fix-Retry", branch: "fix/retry",
                    path: #"C:\Users\mira\.cove\worktrees\harbor\Fix-Retry"#, isMain: false, running: false),
            ]
        )
        #expect(
            NewSessionRules.freshPath(project, name: "new-wt", platform: .windows)
                == #"C:\Users\mira\.cove\worktrees\harbor\new-wt"#)
        #expect(
            NewSessionRules.freshPath(project, name: "", platform: .windows)
                == #"C:\Users\mira\.cove\worktrees\harbor\"#)

        let dev = NewSessionDeviceOption(
            domainID: "d", deviceID: "dev-win", deviceName: "Windows PC",
            platform: .windows, online: true, agents: [])
        let world = NewSessionWorld(domainID: "d", devices: [dev], projects: [project], projectsLoaded: true)
        let target = NewSessionTarget(
            domainID: "d", deviceID: "dev-win",
            place: .fresh(projectID: "ws-win", FreshWorktree(name: "demo", branch: .new("demo", base: "main"))))
        #expect(
            NewSessionRules.placeName(world, target: target)
                == NewSessionPlaceName(name: "demo", path: #"C:\Users\mira\.cove\worktrees\harbor\demo"#))

        var form = NewWorktreeForm(name: "fix-retry", base: "main")
        #expect(form.validation(in: project, branches: [], platform: .windows).issue == .taken("fix-retry"))
        #expect(form.validation(in: project, branches: [], platform: .linux).issue == nil)
        form.setName("other")
        #expect(form.validation(in: project, branches: [], platform: .windows).issue == nil)

        let page = ImportFolderPage(
            path: #"C:\Users\mira\code"#, platform: .windows, imported: false, folders: [], next: nil)
        #expect(page.title == "code")
        let driveRoot = ImportFolderPage(
            path: #"C:\"#, platform: .windows, imported: false, folders: [], next: nil)
        #expect(driveRoot.title == #"C:\"#)
    }
}

@Suite @MainActor
struct WindowsSessionModelTests {
    private let stamp = Timestamp(rawValue: "2026-12-19T12:00:00Z")
    private let home = #"C:\Users\mira"#
    private let root = #"C:\Users\mira\code\harbor"#

    private func windowsHarness() async throws -> MenuHarness {
        let h = try await MenuHarness.connected()
        let deviceID = h.row.device
        if var dev = h.domain.devices[deviceID] {
            dev.platform = .windows
            h.domain.apply(.devices(.init(cursor: Cursor(epoch: 1, seq: 99), upserts: [dev])))
        }
        if var session = h.domain.sessions[h.detail.sessionID] {
            session.worktree = CoveSession.WorktreeSession(id: "wt-win", path: root, branch: "main")
            h.domain.apply(.sessions(.init(cursor: Cursor(epoch: 1, seq: 100), upserts: [session])))
        }
        return h
    }

    @Test func importProjectUsesTheHomeDriveListAndOpensRootsInPlace() async throws {
        let h = try await windowsHarness()
        let model = h.coordinator.newSession
        model.open(from: .session(ScopedSessionID(domainID: h.domain.id, sessionID: h.row.summary.id)))
        var browser = ImportFolderBrowser()
        #expect(browser.location == .home)
        let drive = #"D:\"#
        try await h.server.reply(
            CoveOps.fsBrowse.name,
            with: FsBrowseResult(
                items: [.init(name: "code", isRepo: false)], next: "code", path: home,
                drives: [.init(path: #"C:\"#), .init(path: drive, workspace: "ws-drive")]))
        browser.receive(try await model.folders(deviceID: h.row.device, path: browser.path))
        #expect(browser.rows.map(\.name) == ["code"])
        try await h.server.reply(
            CoveOps.fsBrowse.name,
            with: FsBrowseResult(items: [.init(name: "notes", isRepo: false)], path: home))
        browser.receive(
            try await model.folders(deviceID: h.row.device, path: browser.path, after: browser.page?.next),
            appending: true)
        #expect(browser.rows.map(\.name) == ["code", "notes"])
        let leftHome = browser.goUp()
        #expect(leftHome)
        #expect(browser.location == .thisPC)
        #expect(browser.page == nil)
        #expect(browser.rows.map(\.name) == [#"C:\"#, drive])
        #expect(browser.rows.map(\.imported) == [false, true])
        let root = try #require(browser.rows.last)
        #expect(!root.isGitRepo)
        #expect(root.isSelectable)
        browser.enter(root)
        #expect(browser.path == drive)
        try await h.server.reply(
            CoveOps.fsBrowse.name,
            with: FsBrowseResult(items: [.init(name: "code", isRepo: false)], path: drive, workspace: "ws-drive"))
        let rootPage = try await model.folders(deviceID: h.row.device, path: browser.path)
        browser.receive(rootPage)
        #expect(browser.page?.title == drive)
        #expect(browser.page?.imported == true)
        let code = try #require(browser.rows.first)
        browser.enter(code)
        #expect(browser.path == #"D:\code"#)
        let leftCode = browser.goUp()
        #expect(leftCode)
        #expect(browser.path == drive)
        browser.receive(rootPage)
        let leftRoot = browser.goUp()
        #expect(leftRoot)
        #expect(browser.location == .thisPC)
        #expect(browser.rows.last == root)
        let calls = await h.server.calls[CoveOps.fsBrowse.name] ?? []
        #expect(calls.map { $0["path"]?.stringValue } == [nil, nil, drive])
        #expect(calls.allSatisfy { $0["device"]?.stringValue == h.row.device })
        #expect(await h.server.calls[CoveOps.repoAdd.name] == nil)
    }

    @Test func importProjectCanLeaveHomeBeforeReloadCompletes() {
        let drive = DirectoryEntryItem(name: #"D:\"#, path: #"D:\"#, isGitRepo: false)
        let code = DirectoryEntryItem(name: "code", path: #"\#(home)\code"#, isGitRepo: false)
        var browser = ImportFolderBrowser()
        browser.receive(
            ImportFolderPage(
                path: home, platform: .windows, imported: false, folders: [code], next: nil, drives: [drive]))
        browser.enter(code)
        let leftCode = browser.goUp()
        #expect(leftCode)
        #expect(browser.location == .home)
        #expect(browser.page == nil)
        let leftHome = browser.goUp()
        #expect(leftHome)
        #expect(browser.location == .thisPC)
        #expect(browser.rows == [drive])
    }

    @Test func importProjectCanEnterAnImportedFolderButCannotImportItOrARepositoryTwice() {
        for platform in [Device.Platform.windows, .macos, .linux] {
            let path = platform == .windows ? home : "/home/mira"
            let code = DirectoryEntryItem(
                name: "code", path: DevicePath.join(path, "code", platform: platform),
                isGitRepo: false, workspaceID: "ws-code")
            let repo = DirectoryEntryItem(
                name: "repo", path: DevicePath.join(path, "repo", platform: platform),
                isGitRepo: true, workspaceID: "ws-repo")
            let fresh = DirectoryEntryItem(
                name: "fresh", path: DevicePath.join(path, "fresh", platform: platform), isGitRepo: true)
            var browser = ImportFolderBrowser()
            browser.receive(
                ImportFolderPage(
                    path: path, platform: platform, imported: false, folders: [code, repo, fresh], next: nil))
            #expect(browser.rows.map(\.isSelectable) == [true, false, true])
            browser.enter(code)
            #expect(browser.path == code.path)
            browser.receive(
                ImportFolderPage(path: code.path, platform: platform, imported: true, folders: [], next: nil))
            #expect(browser.page?.imported == true)
        }
    }

    @Test func importProjectStopsAtHomeWithoutDriveSupport() {
        for platform in [Device.Platform.windows, .macos, .linux] {
            let path = platform == .windows ? home : "/home/mira"
            let folder = DirectoryEntryItem(
                name: "code", path: DevicePath.join(path, "code", platform: platform), isGitRepo: false)
            let page = ImportFolderPage(
                path: path, platform: platform, imported: false, folders: [folder], next: nil,
                drives: platform == .windows ? [] : [.init(name: #"C:\"#, path: #"C:\"#, isGitRepo: false)])
            var browser = ImportFolderBrowser()
            browser.receive(page)
            browser.enter(folder)
            let leftCode = browser.goUp()
            #expect(leftCode)
            #expect(browser.location == .home)
            browser.receive(page)
            let leftHome = browser.goUp()
            #expect(!leftHome)
            #expect(browser.location == .home)
        }
    }

    @Test func windowsDirectoryBrowsesLocksCaseInsensitivelyAndChecksHomeForTrash() async throws {
        let h = try await windowsHarness()
        #expect(h.detail.devicePlatform == .windows)
        #expect(h.detail.fileRoot == root)
        let folder = SessionDirectory(session: h.detail, path: root)
        #expect(folder.title == "harbor")

        let sub = FsListResult.ItemResult(
            name: "src", path: #"\#(root)\src"#, kind: .dir, mtime: stamp, hasChanges: true)
        let locked = FsListResult.ItemResult(name: ".ssh", path: #"\#(root)\.ssh"#, kind: .dir, mtime: stamp)
        let file = FsListResult.ItemResult(
            name: "README.md", path: #"\#(root)\README.md"#, kind: .file, mtime: stamp, git: .m)
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: home))
        try await h.server.reply(CoveOps.fsGitStatus.name, with: FsGitStatusResult(items: []))
        try await h.server.reply(CoveOps.fsList.name, with: FsListResult(items: [sub, locked, file]))
        await folder.appear()
        #expect(folder.rows.map(\.name) == [".ssh", "src", "README.md"])

        let srcRow = try #require(folder.rows.first { $0.name == "src" })
        try await h.server.reply(
            CoveOps.fsList.name,
            with: FsListResult(items: [
                .init(name: "retry.ts", path: #"\#(root)\src\retry.ts"#, kind: .file, mtime: stamp, git: .m)
            ]))
        let child = try #require(await folder.open(srcRow))
        #expect(child.title == "src")
        #expect(child.rows.map(\.name) == ["retry.ts"])

        let sshRow = try #require(folder.rows.first { $0.name == ".ssh" })
        await h.server.reject(CoveOps.fsList.name, name: "path_denied")
        #expect(await folder.open(sshRow) == nil)
        #expect(folder.locked(sshRow))
        let upperSsh = SessionFileRow(.init(name: ".SSH", path: #"\#(root)\.SSH"#, kind: .dir, mtime: stamp))
        #expect(folder.locked(upperSsh))

        let readmeRow = try #require(folder.rows.first { $0.name == "README.md" })
        #expect(folder.canTrash(readmeRow))
        let otherDrive = SessionFileRow(.init(name: "x.txt", path: #"D:\other\x.txt"#, kind: .file, mtime: stamp))
        #expect(!folder.canTrash(otherDrive))

        try await h.server.reply(
            CoveOps.fsGitStatus.name,
            with: FsGitStatusResult(items: [.init(path: #"\#(root)\src\retry.ts"#, status: .m)]))
        await folder.toggleFilter()
        #expect(folder.rows.map(\.name) == [#"src\retry.ts"#])
    }

    @Test func windowsReplyToolLinksFallbackSuffixAndMentionsWorkEndToEnd() async throws {
        let h = try await windowsHarness()
        try await h.server.reply(CoveOps.fsBrowse.name, with: FsBrowseResult(items: [], path: home))
        let homeLink = try #require(await h.detail.replyFile(#"~\Documents\todo.md"#))
        #expect(homeLink.path == #"\#(home)\Documents\todo.md"#)
        #expect(homeLink.name == "todo.md")
        #expect(homeLink.directory == #"\#(home)\Documents"#)

        let toolHome = try #require(await h.detail.resolveToolFile(#"~\Documents\todo.md"#, line: 7))
        #expect(toolHome.path == #"\#(home)\Documents\todo.md"# && toolHome.line == 7)

        let unc = try #require(await h.detail.replyFile(#"\\fileserver\team\spec.md"#))
        #expect(unc.path == #"\\fileserver\team\spec.md"# && unc.name == "spec.md")

        // Fallback suffix lookup normalizes `\` -> `/` for node fs/search.
        let deepLink = try #require(await h.detail.replyFile(#"queue\job.ts:9"#))
        #expect(deepLink.fallbackSuffix == "queue/job.ts")
        let doc = SessionFileDocument(session: h.detail, link: deepLink)
        await h.server.reject(CoveOps.fsRead.name, name: "not_found")
        try await h.server.reply(
            CoveOps.fsSearch.name,
            with: FsSearchResult(items: [
                .init(path: #"\#(root)\packages\worker\queue\job.ts"#, kind: .file)
            ]))
        try await h.server.reply(
            CoveOps.fsRead.name,
            with: FsReadResult(
                contentBase64: Data("export const job = 1;".utf8), totalBytes: 21,
                version: String(repeating: "a", count: 64), binary: false, editable: true, eof: true))
        try await h.server.reply(CoveOps.fsGitDiff.name, with: FsGitDiffResult(hunks: []))
        await doc.reload()
        #expect(doc.link.path == #"\#(root)\packages\worker\queue\job.ts"#)
        #expect(doc.link.name == "job.ts")
        #expect(doc.link.platform == .windows)

        // @ mention sends query as typed (node fs/search accepts either separator) and inserts trailing `\` for directories.
        let draft = #"open @src\ret"#
        let mention = try #require(
            WorkspaceMention(
                draft: draft, selection: NSRange(location: draft.utf16.count, length: 0),
                root: root, platform: .windows))
        try await h.server.reply(
            CoveOps.fsSearch.name,
            with: FsSearchResult(items: [
                .init(path: #"\#(root)\src"#, kind: .dir),
                .init(path: #"\#(root)\src\retry.ts"#, kind: .file),
            ]))
        let matches = await h.detail.searchWorkspaceFiles(for: mention)
        #expect(matches.map(\.path) == ["src", #"src\retry.ts"#])
        let dirInserted = try #require(mention.inserting(matches[0], ifCurrent: mention))
        #expect(dirInserted.draft == #"open @src\"#)
        let fileInserted = try #require(mention.inserting(matches[1], ifCurrent: mention))
        #expect(fileInserted.draft == #"open @src\retry.ts "#)
        let searchCalls = await h.server.calls[CoveOps.fsSearch.name] ?? []
        #expect(searchCalls.last?["query"]?.stringValue == #"src\ret"#)

        // Folder browsing joins entries with Windows separators.
        try await h.server.reply(
            CoveOps.fsBrowse.name,
            with: FsBrowseResult(
                items: [.init(name: "code", isRepo: false), .init(name: "harbor", isRepo: true)],
                path: home))
        let browsed = try await h.coordinator.browseDirectories(domainID: h.domain.id, deviceID: h.row.device)
        #expect(browsed.path == home)
        #expect(browsed.drives.isEmpty)
        #expect(browsed.folders.map(\.path) == [#"\#(home)\code"#, #"\#(home)\harbor"#])
    }
}

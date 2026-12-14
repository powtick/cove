import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite
struct WorkspaceMentionTests {
    private func mention(_ draft: String, root: String? = "/repo", caret: Int? = nil) -> WorkspaceMention? {
        WorkspaceMention(draft: draft, selection: NSRange(location: caret ?? draft.utf16.count, length: 0), root: root)
    }

    @Test func onlyTheWordImmediatelyBeforeACollapsedCaretCanStartAMention() {
        #expect(mention("@")?.query == "")
        #expect(mention("\n@src/")?.query == "src/")
        #expect(mention("a@b.org") == nil)
        #expect(mention("@file next") == nil)
        #expect(mention("👀x@") == nil)
        #expect(WorkspaceMention(draft: "@a", selection: NSRange(location: 1, length: 1), root: "/repo") == nil)
        #expect(mention("👀@", caret: 1) == nil)
        #expect(mention("@src", root: nil) == nil)
    }

    @Test func choosingAFolderKeepsSearchingAndAFileKeepsTheTailAndCaret() throws {
        let lead = "🦦 @one.ts\n@sr"
        let draft = lead + "tail"
        let first = try #require(mention(draft, caret: lead.utf16.count))
        let folder = try #require(first.inserting(.init(path: "src", isDirectory: true), ifCurrent: first))
        #expect(folder.draft == "🦦 @one.ts\n@src/tail")
        let second = try #require(WorkspaceMention(draft: folder.draft, selection: folder.caret, root: "/repo"))
        #expect(second.query == "src/")
        let file = try #require(second.inserting(.init(path: "src/é.swift", isDirectory: false), ifCurrent: second))
        #expect(file.draft == "🦦 @one.ts\n@src/é.swift tail")
        #expect(WorkspaceMention(draft: file.draft, selection: file.caret, root: "/repo") == nil)
        #expect(file.caret.location == file.draft.utf16.count - 4)
    }

    @Test func staleChoiceCannotReplaceAnotherWordOrCrossDirectories() throws {
        let draft = "@sr @sr"
        let first = try #require(mention(draft, caret: 3))
        let file = WorkspaceFileMatch(path: "src/x.ts", isDirectory: false)
        #expect(first.inserting(file, ifCurrent: mention(draft, caret: 3))?.draft == "@src/x.ts  @sr")
        #expect(first.inserting(file, ifCurrent: mention(draft)) == nil)
        #expect(first.inserting(file, ifCurrent: mention(draft, root: "/other", caret: 3)) == nil)
        #expect(first.inserting(file, ifCurrent: mention("@sr changed", caret: 3)) == nil)
        #expect(first.inserting(file, ifCurrent: nil) == nil)
    }

    @MainActor @Test func searchUsesTheSessionRootAndDoesNotUploadOrSend() async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)
        let results = FsSearchResult(items: [
            .init(path: root + "/src", kind: .dir), .init(path: root + "/src/App.swift", kind: .file),
            .init(path: root + "/other", kind: "_unknown"),
            .init(path: root + "2/main.swift", kind: .file),
        ])
        try await h.server.reply(CoveOps.fsSearch.name, with: results)
        h.detail.draftText = "check @Sr"
        let request = try #require(mention(h.detail.draftText, root: root))
        let matches = await h.detail.searchWorkspaceFiles(for: request)
        #expect(matches.map(\.path) == ["src", "src/App.swift"])
        #expect(matches.first?.isDirectory == true && matches.last?.isDirectory == false)
        #expect(h.detail.draftText == "check @Sr" && h.detail.attachments.isEmpty)
        let stale = try #require(mention(h.detail.draftText, root: root + "/other"))
        let outdated = await h.detail.searchWorkspaceFiles(for: stale)
        #expect(outdated.isEmpty)
        h.domain.apply(.stateChanged(.disconnected))
        let offline = await h.detail.searchWorkspaceFiles(for: request)
        #expect(offline.isEmpty)
        let calls = await h.server.calls
        let requests = try #require(calls[CoveOps.fsSearch.name])
        #expect(requests.count == 1 && requests.first?["query"]?.stringValue == "Sr")
        #expect(requests.first?["session"]?.stringValue == h.detail.sessionID)
        #expect(calls["session/prompt"] == nil)
    }

    @MainActor @Test func pickingADirectorySearchesAgainAndOnlySendSubmitsThePathAsText() async throws {
        let h = try await MenuHarness.connected()
        let root = try #require(h.detail.fileRoot)
        let search = CoveOps.fsSearch.name
        h.detail.draftText = "see @sr later"
        var caret = NSRange(location: "see @sr".utf16.count, length: 0)
        for item in [
            FsSearchResult.ItemResult(path: root + "/src", kind: .dir),
            FsSearchResult.ItemResult(path: root + "/src/x.ts", kind: .file),
        ] {
            let current = try #require(WorkspaceMention(draft: h.detail.draftText, selection: caret, root: root))
            try await h.server.reply(search, with: FsSearchResult(items: [item]))
            let matches = await h.detail.searchWorkspaceFiles(for: current)
            let match = try #require(matches.first)
            let edit = try #require(current.inserting(match, ifCurrent: current))
            h.detail.draftText = edit.draft
            caret = edit.caret
        }
        let calls = await h.server.calls
        #expect(calls[search]?.compactMap { $0["query"]?.stringValue } == ["sr", "src/"])
        #expect(calls["session/prompt"] == nil && h.detail.attachments.isEmpty)
        #expect(h.detail.draftText == "see @src/x.ts  later")
        try await h.server.reply(
            "session/prompt", with: InputReceipt(inputID: "sent", state: .delivered, replayed: false))
        await h.detail.sendCurrentDraft()
        let prompts = try #require(await h.server.calls["session/prompt"])
        #expect(prompts.count == 1)
        #expect(
            prompts.first?["parts"]
                == .array([.object(["type": .string("text"), "text": .string("see @src/x.ts  later")])]))
    }
}

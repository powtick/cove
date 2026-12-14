import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

extension LiveBackgroundTests {
    private func pagedTask() async throws -> (MenuHarness, BackgroundEntry, BackgroundPages) {
        let (h, _) = try await Self.subscribed()
        let task = try #require(h.detail.background["serve"])
        let pages = BackgroundPages()
        let method = CoveOps.sessionTaskOutput.name
        try await h.server.reply(
            method, with: SessionTaskOutputResult(items: ["new", "\u{1B}[31mred"], next: "previous"))
        await pages.load(task, in: h.detail)
        #expect(pages.lines.map(\.text) == ["\u{1B}[31mred", "new"])
        #expect(pages.hasMore)
        try await h.server.reply(method, with: SessionTaskOutputResult(items: ["old", "oldest"], next: "expired"))
        await pages.load(task, in: h.detail, older: true)
        #expect(pages.lines.map(\.text) == ["oldest", "old", "\u{1B}[31mred", "new"])
        return (h, task, pages)
    }

    @Test func scrollingUpFreezesLoadedOutputUntilFollowingResumes() async throws {
        let (h, task, pages) = try await pagedTask()
        let method = CoveOps.sessionTaskOutput.name
        let original = pages.lines
        var update = h.detail.background.snapshot
        let i = try #require(update.items.firstIndex { $0.id == task.task?.toolCall })
        update.items[i].rev += 1
        h.detail.background.apply(update)
        let revised = try #require(h.detail.background[task.id])
        #expect(revised != task)
        try await h.server.reply(method, with: SessionTaskOutputResult(items: ["latest"]))
        await pages.load(revised, in: h.detail, following: false)
        #expect(await h.server.calls[method]?.count == 2)
        #expect(pages.lines == original && pages.hasMore)
        await pages.load(revised, in: h.detail, following: true)
        let calls = try #require(await h.server.calls[method])
        #expect(calls.map { $0["after"] } == [nil, .string("previous"), nil])
        #expect(pages.lines.map(\.text) == ["latest"])
    }

    @Test(arguments: [false, true])
    func retryUsesTheFailedPageDirection(older: Bool) async throws {
        let (h, task, pages) = try await pagedTask()
        let method = CoveOps.sessionTaskOutput.name
        let before = pages.lines
        await h.server.reject(method, name: CoveErrorName.unknownTask.rawValue)
        await pages.load(task, in: h.detail, older: older)
        #expect(pages.failure != nil && pages.hasMore && pages.lines == before)
        try await h.server.reply(method, with: SessionTaskOutputResult(items: ["retried"]))
        await pages.retry(task, in: h.detail)
        let calls = try #require(await h.server.calls[method])
        let cursor: JSONValue? = older ? .string("expired") : nil
        #expect(calls.map { $0["after"] } == [nil, .string("previous"), cursor, cursor])
        #expect(pages.failure == nil && !pages.hasMore)
        #expect(pages.lines.map(\.text) == ["retried"] + (older ? before.map(\.text) : []))
    }

    @Test func taskTailUsesServerCursorAndDiscardsExpiredPages() async throws {
        let (h, task, pages) = try await pagedTask()
        let method = CoveOps.sessionTaskOutput.name
        await h.server.reject(method, name: CoveErrorName.invalidParams.rawValue)
        try await h.server.reply(method, with: SessionTaskOutputResult(items: ["reset"]))
        await pages.load(task, in: h.detail, older: true)
        #expect(!pages.hasMore && pages.lines.map(\.text) == ["reset"])
        await pages.load(task, in: h.detail, older: true)
        let calls = try #require(await h.server.calls[method])
        #expect(calls.map { $0["after"] } == [nil, .string("previous"), .string("expired"), nil])
        #expect(calls.allSatisfy { $0["session"] == .string(h.detail.sessionID) && $0["task"] == .string("serve") })
    }

    @Test func monitorPreservesUntimedEventsAndInvalidFirstPageDoesNotLoop() async throws {
        let (h, _) = try await Self.subscribed()
        let monitor = try #require(h.detail.background["ci"])
        let pages = BackgroundPages()
        let method = CoveOps.sessionMonitorEvents.name
        let stamp = h.detail.background.snapshot.now
        try await h.server.reply(
            method, with: SessionMonitorEventsResult(items: [.init(at: stamp, text: "2")], next: "1"))
        try await h.server.reply(method, with: SessionMonitorEventsResult(items: [.init(text: "1")]))
        await pages.load(monitor, in: h.detail)
        await pages.load(monitor, in: h.detail, older: true)
        #expect(pages.lines.map(\.text) == ["1", "2"])
        #expect(pages.lines.map(\.at) == [nil, stamp.date])
        await h.server.reject(method, name: CoveErrorName.invalidParams.rawValue)
        await pages.load(monitor, in: h.detail)
        #expect(pages.failure != nil)
        let calls = try #require(await h.server.calls[method])
        #expect(calls.map { $0["after"] } == [nil, .string("1"), nil])
        #expect(calls.allSatisfy { $0["task"] == .string("ci") })
        #expect(await h.server.calls[CoveOps.sessionTaskOutput.name] == nil)
    }
}

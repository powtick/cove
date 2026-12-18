import Testing

@testable import CoveKit

@Suite("Process groups")
struct ProcessGroupTests {
    private func tool(
        _ id: String, _ kind: TimelineToolCall.Kind = .read, _ status: TimelineToolCall.Status = .completed,
        parts: [TimelineToolPart] = [], background: Bool = false
    ) -> TurnStep {
        var call = TimelineToolCall(
            id: id, callID: id, kind: kind, title: "Read \(id).swift", status: status,
            startedAtISO: "2026-12-18T00:00:00.000Z", parts: parts)
        if background { call.backgroundID = "bg-\(id)" }
        return .tool(call)
    }

    private func thought(_ id: String, text: String = "", durationMs: Int? = 1200) -> TurnStep {
        .thinking(
            id: id, text: text, isSummary: !text.isEmpty, durationMs: durationMs, streaming: false,
            startedAtISO: "2026-12-18T00:00:00.000Z")
    }

    private func note(_ id: String) -> TurnStep { .commentary(id: id, text: "Checking \(id)", streaming: false) }

    private func group(_ block: TurnBlock) throws -> ProcessGroup {
        guard case .group(let group) = block else { throw GroupMissing() }
        return group
    }

    private struct GroupMissing: Error {}

    @Test func toolsAndThinkingBetweenCommentariesFoldIntoOneGroupInOrder() throws {
        let steps = [
            note("c1"), thought("r1", text: "Plan the change"), tool("t1"), tool("t2", .execute), thought("r2"),
            tool("t3"), note("c2"), tool("t4", .edit), note("c3"), thought("r3"),
        ]
        let blocks = TurnBlock.blocks(of: steps, lastItemID: "r3")
        // Everything between two commentaries is one group, a lone call or thought too: the line never changes shape.
        #expect(blocks.map(\.id) == ["c1", "group-r1", "c2", "group-t4", "c3", "group-r3"])

        let first = try group(blocks[1])
        #expect(first.steps.map(\.id) == ["r1", "t1", "t2", "r2", "t3"])
        #expect(first.summary.all.counts == [.init(category: .read, count: 2), .init(category: .run, count: 1)])
        #expect(first.summary.all.thoughts == 2)
        #expect(!first.isLast)

        let last = try group(blocks[5])
        #expect(last.isLast)
        #expect(last.summary.current?.kind == nil)
        #expect(last.summary.beforeCurrent == ProcessSummary.Tally([TurnStep]()))
    }

    @Test func stillActionableCallsAndCreationsSplitGroups() throws {
        let steps = [
            tool("t1"), tool("t2", .search), tool("bg", .execute, .running, background: true), tool("t3", .fetch),
            tool("t4", .mcp), tool("t5", .webSearch), tool("ask", .other, .pending),
        ]
        let blocks = TurnBlock.blocks(of: steps, lastItemID: "ask")
        #expect(blocks.map(\.id) == ["group-t1", "bg", "group-t3", "ask"])
        #expect(blocks.filter(\.staysVisible).map(\.id) == ["bg", "ask"])
        let middle = try group(blocks[2])
        #expect(
            middle.summary.all.counts == [
                .init(category: .fetch, count: 1), .init(category: .tool, count: 1),
                .init(category: .search, count: 1),
            ])
        #expect(!middle.isLast)
    }

    @Test func runningLineShowsTheLatestStepAndCountsTheOnesBeforeIt() throws {
        let steps = [tool("t1"), thought("r1"), tool("t2"), tool("t3", .execute, .running)]
        let line = try group(try #require(TurnBlock.blocks(of: steps, lastItemID: "t3").first))
        let current = try #require(line.summary.current)
        #expect(current.kind == .execute)
        #expect(current.isRunning)
        #expect(current.failure == nil)
        #expect(line.summary.beforeCurrent.counts == [.init(category: .read, count: 2)])
        #expect(line.summary.beforeCurrent.thoughts == 1)
        // The earlier counts drop a category whose only call is the current one.
        let lone = try group(
            try #require(TurnBlock.blocks(of: [thought("r"), tool("x", .execute)], lastItemID: "x").first))
        #expect(lone.summary.beforeCurrent == ProcessSummary.Tally([thought("r")]))
        #expect(line.summary.all.counts == [.init(category: .read, count: 2), .init(category: .run, count: 1)])
    }

    @Test func openedTheLineIsEveryCountAndClosedWhatHappensNowLeads() throws {
        let steps = [tool("t1"), thought("r1"), tool("t2", .execute, .running)]
        let summary = try group(try #require(TurnBlock.blocks(of: steps, lastItemID: "t2").first)).summary
        let current = try #require(summary.current)
        #expect(
            summary.line(isCurrent: true, betweenSteps: nil, isOpen: false)
                == .step(current, counts: summary.beforeCurrent))
        // Opened, the running step is the list's last line and the line counts every step, the running one too.
        #expect(summary.line(isCurrent: true, betweenSteps: nil, isOpen: true) == .counts(summary.all))
        #expect(summary.all.counts == [.init(category: .read, count: 1), .init(category: .run, count: 1)])
        #expect(summary.line(isCurrent: false, betweenSteps: nil, isOpen: false) == .counts(summary.all))

        let finished = try group(
            try #require(TurnBlock.blocks(of: [tool("t1"), thought("r1")], lastItemID: "r1").first)
        ).summary
        #expect(
            finished.line(isCurrent: true, betweenSteps: "Thinking", isOpen: false)
                == .between("Thinking", counts: finished.all))
        #expect(finished.line(isCurrent: true, betweenSteps: "Thinking", isOpen: true) == .counts(finished.all))
        #expect(finished.line(isCurrent: true, betweenSteps: nil, isOpen: false) == .counts(finished.all))
    }

    @Test func aCallStillRunningLeadsEvenAfterALaterParallelCallFinished() throws {
        let steps = [tool("a"), tool("b", .execute, .running), tool("c")]
        let line = try group(try #require(TurnBlock.blocks(of: steps, lastItemID: "c").first))
        #expect(line.summary.current?.id == "b")
        #expect(line.summary.beforeCurrent.counts == [.init(category: .read, count: 2)])
    }

    @Test func theRunningTurnEndsInAGroupOnlyWhenItsLatestItemJoinsOne() {
        func turn(_ items: [TimelineItem]) -> TimelineTurn {
            TimelineTurn(id: "t", status: .running, startedAtISO: "2026-12-18T00:00:00.000Z", items: items)
        }
        let call = TimelineToolCall(
            id: "x", callID: "x", kind: .execute, title: "bun test", status: .completed,
            startedAtISO: "2026-12-18T00:00:00.000Z", parts: [])
        #expect(turn([.toolCall(call)]).endsInProcessGroup)
        #expect(
            turn([
                .reasoning(id: "r", text: "", isSummary: false, durationMs: 10, isStreaming: false, startedAtISO: nil)
            ])
            .endsInProcessGroup)
        #expect(!turn([.toolCall(call), .commentary(id: "c", text: "Next", isStreaming: false)]).endsInProcessGroup)
        let asking = TimelineToolCall(
            id: "y", callID: "y", kind: .other, title: "Ask", status: .pending,
            startedAtISO: "2026-12-18T00:00:00.000Z", parts: [])
        #expect(!turn([.toolCall(asking)]).endsInProcessGroup)
    }

    @Test func aFailedLatestStepCarriesItsReason() throws {
        func failure(_ parts: [TimelineToolPart]) throws -> ProcessSummary.Failure? {
            let steps = [tool("t1"), tool("t2", .execute, .failed, parts: parts)]
            return try group(try #require(TurnBlock.blocks(of: steps, lastItemID: "t2").first)).summary.current?
                .failure
        }
        #expect(
            try failure([.error(id: "e", message: "\n  \ncommand not found\nmore")]) == .message("command not found"))
        let command = TimelineToolPart.command(
            id: "c", command: "bun test", exitCode: 2, durationMs: 10, lines: [], totalBytes: nil,
            isTruncated: false, contentField: "content.0")
        #expect(try failure([command]) == .exitCode(2))
        #expect(try failure([]) == .unknown)
    }
}

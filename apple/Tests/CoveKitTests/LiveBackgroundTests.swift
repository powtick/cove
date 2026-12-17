import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Background over the domain connection", .timeLimit(.minutes(1)))
@MainActor
struct LiveBackgroundTests {
    @Test func listUsesHubSummaryWithoutChangingForegroundActivity() throws {
        var row = try #require(MockHubFixture.loadDefault().sessions.first { $0.archivedAt == nil })
        row.summary.state.activity = .idle
        row.summary.state.error = nil
        row.summary.state.startupBlocked = nil
        row.summary.state.background = nil
        row.summary.state.subagents = nil
        row.summary.pendingInteractions = 0
        row.seenAt = row.summary.lastActivityAt
        row.background = .init(count: 2, status: .failed)
        #expect(SessionStatusRules.dotState(for: row, domainReachable: true, deviceOnline: true) == .running)
        let header = SessionProjector.project(
            domainID: "hub", sessionID: row.summary.id, snapshot: nil, coveSession: row, status: nil,
            streamedTexts: [:], deviceName: "Mac", deviceOnline: true, domainReachable: true
        ).header
        #expect(header.dotState == .running && !header.isWorking)
        row.background = .init(count: 0, status: .failed)
        #expect(SessionStatusRules.dotState(for: row, domainReachable: true, deviceOnline: true) == .none)
        row.background = .init(count: 1, status: .waiting)
        #expect(SessionStatusRules.dotState(for: row, domainReachable: true, deviceOnline: true) == .waiting)
        #expect(SessionStatusRules.dotState(for: row, domainReachable: true, deviceOnline: false) == .offline)
        #expect(row.summary.state.activity == .idle)
    }

    static func subscribed(_ name: String = "claude", card: String? = nil, harness: MenuHarness? = nil) async throws
        -> (
            MenuHarness, SessionSnapshot
        )
    {
        let h: MenuHarness
        if let harness { h = harness } else { h = try await MenuHarness.connected() }
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try #require(fixture.abpSnapshots[h.detail.sessionID])
        let fixtures = BackgroundTests()
        let sample = try fixtures.sample(name)
        snapshot.session.state = sample.state
        snapshot.session.capabilities = sample.capabilities
        snapshot.turns = sample.turns
        snapshot.items = sample.items
        snapshot.interactions = sample.interactions
        if let card {
            let cards = try JSONDecoder().decode([String: Interaction].self, from: fixtures.data("background-cards"))
            snapshot.interactions = [try #require(cards[card])]
        }
        snapshot.inputs = []
        snapshot.hasMoreBefore = false
        try await h.server.reply("session/subscribe", with: SubscribeResult.snapshot(.init(snapshot: snapshot)))
        try await h.server.reply(CoveOps.sessionSwitchHistory.name, with: SessionSwitchHistoryResult(items: []))
        await h.detail.subscribe()
        try #require(h.detail.failure == nil)
        return (h, snapshot)
    }

    @Test func onlyActiveGoalsAppearInTheHeaderAndBackground() async throws {
        let (h, snapshot) = try await Self.subscribed()
        let start = try #require(snapshot.session.updatedAt.date)
        let text = "Finish the review"
        let cases: [(status: String?, text: String, expected: String?)] = [
            (nil, text, text), ("active", text, text), ("paused", text, text),
            ("completed", text, nil), ("done", text, nil), ("cleared", text, nil), ("active", " \n ", nil),
        ]
        for (index, goal) in cases.enumerated() {
            let at = Timestamp(start.addingTimeInterval(TimeInterval(index + 1)))
            let extras = [
                AgentExtra(key: "note", label: "Note", text: "Other text", updatedAt: at),
                AgentExtra(key: "goal", label: "Goal", text: goal.text, status: goal.status, updatedAt: at),
            ]
            try await h.server.pushEvent(
                .init(
                    session: h.detail.sessionID, epoch: snapshot.cursor.epoch, seq: snapshot.cursor.seq + index + 1,
                    event: .sessionUpdated(.init(extras: .value(extras), updatedAt: at))))
            while h.detail.background.snapshot.now != at {
                try Task.checkCancellation()
                await Task.yield()
            }
            #expect(h.detail.header.goalText == goal.expected, "\(goal)")
            #expect(h.detail.background.snapshot.goal == goal.expected, "\(goal)")
        }
    }

    @Test func subscribedTimelineKeepsChildrenAndEventsOffMainThread() async throws {
        let (h, snapshot) = try await Self.subscribed()
        let all = h.detail.turns.flatMap(\.items)
        #expect(!all.contains { $0.id == "call-inner" })
        let call = try #require(all.first(where: { $0.id == "call-review" }))
        guard case .toolCall(let tool) = call else {
            Issue.record("Missing agent card")
            return
        }
        #expect(tool.backgroundID == "review")
        for item in snapshot.items {
            if case .backgroundEvent = item.body { #expect(!all.contains { $0.id == item.id }) }
        }
    }

    @Test func createdSessionFollowsTheInnerToolEvenWhenTheNextTurnBelongsToMain() async throws {
        let (h, snapshot) = try await Self.subscribed()
        let detail = h.detail
        let tool = try #require(snapshot.items.last)
        #expect(tool.parent == "call-inner")
        let later = Timestamp(rawValue: "2026-12-05T10:30:00Z")
        let turn = Turn(id: "t3", pos: tool.pos + 1, initiator: Actor(kind: .user), status: .running, startedAt: later)
        var next = try #require(snapshot.items.first)
        next.id = "next"
        next.turn = turn.id
        next.pos = turn.pos + 1
        next.createdAt = later
        for (offset, event) in [Event.turnStarted(turn), .itemAdded(next)].enumerated() {
            try await h.server.pushEvent(
                .init(
                    session: detail.sessionID, epoch: snapshot.cursor.epoch,
                    seq: snapshot.cursor.seq + offset + 1, event: event))
        }
        while detail.background.snapshot.items.last?.id != next.id {
            try Task.checkCancellation()
            await Task.yield()
        }

        var child = h.row
        child.summary.id = "peer"
        child.summary.title = "Review"
        child.summary.createdAt = Timestamp(rawValue: "2026-12-05T10:29:40Z")
        child.createdBy = .agent(session: detail.sessionID)
        h.domain.replaceSessions([h.row, child], cursor: nil)
        await detail.refreshFromClient()

        let inner = detail.background.turns(for: "inner")
        let source = try #require(inner.first { $0.id == tool.turn })
        #expect(source.items.map(\.id).suffix(2) == [tool.id, "created-peer"])
        let other = detail.turns + detail.background.turns(for: "review") + detail.background.turns(for: "index")
        #expect(!other.flatMap(\.items).contains { $0.id == "created-peer" })
        let rows = inner.flatMap(\.items).compactMap { item -> SessionCreation? in
            if case .created(let row) = item { return row }
            return nil
        }
        #expect(rows.map(\.peer.title) == ["Review"])
        #expect(rows.first?.device == h.domain.deviceNames[child.device])
    }

    @Test func creationUsesTimeWhenConcurrentToolsAreRecordedOutOfOrder() async throws {
        let (h, _) = try await Self.subscribed()
        var child = h.row
        child.summary.id = "peer"
        // The fixture records call-read at :31 before call-serve at :30.
        child.summary.createdAt = Timestamp(rawValue: "2026-12-05T10:26:32Z")
        child.createdBy = .agent(session: h.detail.sessionID)
        h.domain.replaceSessions([h.row, child], cursor: nil)
        await h.detail.refreshFromClient()
        let agent = h.detail.background.turns(for: "index").flatMap(\.items)
        #expect(agent.map(\.id).suffix(2) == ["call-read", "created-peer"])
        #expect(!h.detail.turns.flatMap(\.items).contains { $0.id == "created-peer" })
    }

    @Test func approvalNeverOffersAnotherThreadsPlanWhenLaunchIsOutsideTheLoadedTail() throws {
        var sample = try BackgroundTests().sample()
        sample.interactions[0].kind = .planApproval
        sample.interactions[0].subject = nil
        var main = try #require(sample.items.first)
        main.id = "main-plan"
        main.parent = nil
        main.body = .planDocument(.init(text: "main"))
        var child = main
        child.id = "agent-plan"
        child.parent = "call-inner"
        child.body = .planDocument(.init(text: "inner"))
        sample.items += [child, main]
        #expect(SessionBackground(snapshot: sample).card?.planMarkdown == "inner")
        sample.items = [child, main]
        #expect(SessionBackground(snapshot: sample).card?.planMarkdown == nil)
        sample.interactions[0].subagent = nil
        #expect(SessionBackground(snapshot: sample).card?.planMarkdown == "main")
    }

    @Test func patchMovesWaitingCardAndChangesCapabilities() async throws {
        let (h, snapshot) = try await Self.subscribed()
        let detail = h.detail
        #expect(detail.background.count == 4)
        #expect(detail.background.canCompose("review"))
        #expect(detail.background["review"]?.dot == .waiting)
        #expect(detail.background.cardOwner(visibleAgent: "review") == "review")
        #expect(detail.background.turns(for: "review").flatMap(\.items).contains { $0.id == "call-inner" })
        #expect(detail.background.wake(for: "t2")?.source != nil)
        var state = snapshot.session.state
        state.background?.count = 9
        state.background?.incomplete = true
        state.background?.tasks = []
        state.subagents?[0].name = "updated"
        try await h.server.pushEvent(
            .init(
                session: detail.sessionID, epoch: snapshot.cursor.epoch,
                seq: snapshot.cursor.seq + 1, event: .sessionUpdated(.init(state: state, capabilities: .init()))))
        while detail.background["done"]?.name != "updated" {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(detail.background.count == 4)
        #expect(detail.background["serve"]?.active == true)
        #expect(!detail.background.canCompose("review") && !detail.background.canStop("serve"))
    }
}

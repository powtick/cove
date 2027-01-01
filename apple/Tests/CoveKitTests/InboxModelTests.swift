import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// Ticking off, putting off and taking back: which marks go out, and what the page shows meanwhile.
@Suite("Inbox marks", .timeLimit(.minutes(1)))
@MainActor
struct InboxModelTests {
    private func entry(
        _ id: String, _ kind: InboxEntry.Kind = .error, state: InboxEntry.State = .open, version: Int = 1,
        session: String? = nil, waits: Bool = false
    ) -> InboxEntry {
        InboxEntry(
            id: id, kind: kind, state: state, version: version, session: session, request: id, occurrence: "o",
            waits: waits, title: id, at: "2026-12-07T01:00:00.000Z", seen: false)
    }

    @Test func switchingDestinationKeepsTheTopicAndNewSessionPicks() {
        let topic = SessionTopic(
            id: "t", name: "Reviews", repo: "harbor", mainSession: "lead", open: 1, waiting: 0, closed: 0, version: 1,
            createdAt: "2026-12-07T01:00:00.000Z", updatedAt: "2026-12-07T01:00:00.000Z")
        var destination = EventDestination()
        destination.select(.init(topic), for: .topic)
        destination.mode = .newSession
        #expect(destination.selected == nil)
        destination.mode = .topic
        #expect(destination.selected?.lead == "lead")
        #expect(destination.selected?.detail == "harbor")
    }

    @Test func pluginEventsHaveTheirOwnGroupAndCount() async throws {
        var entry = entry("Invoice", .pending)
        entry.event = .init(type: "mail", actor: "Sender", source: "Inbox", test: false, count: 2)
        let (h, inbox) = try await harness([entry])
        let value = try item("Invoice", h)
        #expect(value.text == "Invoice")
        #expect(value.subtitle.hasPrefix("Sender · Inbox · 2"))
        #expect(inbox.page.sources[.plugins] == 1)
    }

    @Test func pluginAccountStaysVisibleBeforeSessionAndEventDetails() async throws {
        var approval = entry("Approval", .pending)
        approval.pluginName = "Mail"
        approval.pluginAccount = "Work"
        var event = entry("Invoice", .pending)
        event.pluginName = "Mail"
        event.pluginAccount = "Personal"
        event.event = .init(type: "mail", actor: "Sender", source: "Inbox", test: false, count: 1)
        let (h, _) = try await harness([approval, event])
        let pending = try item("Approval", h)
        let received = try item("Invoice", h)
        #expect(pending.subtitle == "Mail · Work · Approval")
        #expect(received.subtitle == "Mail · Personal · Sender · Inbox")
    }

    private func harness(_ entries: [InboxEntry]) async throws -> (h: MenuHarness, inbox: InboxModel) {
        let h = try await MenuHarness.connected()
        var hello = h.server.fixture.hello
        hello.modules = [.inbox]
        h.domain.apply(.connected(hello))
        h.domain.replaceInbox(entries, cursor: nil)
        return (h, h.coordinator.inbox)
    }

    private func sent(_ method: String, _ h: MenuHarness) async -> [JSONValue] { await h.server.calls[method] ?? [] }

    private func rows(_ inbox: InboxModel) -> [String] {
        inbox.page.groups.flatMap(\.rows).map { $0.moved ? "(\($0.id.entryID))" : $0.id.entryID }
    }

    private func item(_ id: String, _ h: MenuHarness) throws -> InboxItem {
        try #require(h.coordinator.appStore.inboxItems.first { $0.id.entryID == id })
    }

    /// The marks sent so far have their answers.
    private func answered(_ inbox: InboxModel) async {
        for mark in inbox.sent.values { _ = await mark.value }
    }

    private func question(_ h: MenuHarness) -> InboxEntry {
        var row = entry("q", .pending, session: h.detail.sessionID)
        row.interactionKind = "question"
        h.detail.asyncQuestions = [.init(itemID: "q", text: "Where?", questions: [.init(title: "Where?")])]
        h.domain.inboxTarget = Cursor(epoch: 1, seq: 1)
        h.domain.replaceInbox([row], cursor: h.domain.inboxTarget)
        return row
    }

    @Test func questionFollowsReplayCloseAndReentry() async throws {
        let (h, inbox) = try await harness([])
        let row = question(h)
        let detail = h.detail
        let cursor = Cursor(epoch: 1, seq: 2)
        h.domain.apply(.topicWatchAcknowledged(acks: [.init(topic: .inbox, cursor: cursor, reset: false)], resets: []))
        #expect(detail.activeAsyncQuestion == nil)
        h.domain.replaceInbox([], cursor: cursor)
        #expect(detail.activeAsyncQuestion == nil)
        h.domain.apply(inbox: [row], removes: nil)
        #expect(detail.activeAsyncQuestion?.itemID == "q")
        await h.server.reject(CoveOps.inboxDone.name, name: "internal")
        detail.dismissAsyncQuestion("q")
        #expect(detail.activeAsyncQuestion == nil)
        await answered(inbox)
        #expect(detail.activeAsyncQuestion != nil && detail.failure != nil)
        try await h.server.reply(
            CoveOps.inboxDone.name, with: InboxDoneResult(entry: entry("q", state: .done, version: 2)))
        detail.dismissAsyncQuestion("q")
        await answered(inbox)
        #expect(await sent(CoveOps.inboxDone.name, h).map { $0["version"]?.intValue } == [1, 1])
        h.domain.apply(inbox: nil, removes: ["q"])
        await h.coordinator.releaseDetailModel(for: detail.scopedID)
        let again = try #require(h.coordinator.detailModel(for: detail.scopedID))
        again.asyncQuestions = detail.asyncQuestions
        #expect(again.activeAsyncQuestion == nil)
        again.reopenAsyncQuestion("q")
        #expect(again.activeAsyncQuestion?.itemID == "q")
        again.dismissAsyncQuestion("q")
        #expect(again.activeAsyncQuestion == nil)
        #expect(await sent(CoveOps.inboxDone.name, h).count == 2)
    }

    @Test func questionFollowsLaterManualOpenRestoreAndRemoteClose() async throws {
        let (h, inbox) = try await harness([])
        var row = question(h)
        let detail = h.detail
        row.state = .later
        row.version = 2
        try await h.server.reply(CoveOps.inboxLater.name, with: InboxDoneResult(entry: row))
        detail.asyncQuestionDrafts["q"] = .init(answers: [.init(text: "Here")])
        detail.dismissAsyncQuestion("q", later: true)
        #expect(detail.activeAsyncQuestion == nil)
        await answered(inbox)
        #expect(await sent(CoveOps.inboxLater.name, h).map { $0["version"]?.intValue } == [1])
        h.domain.apply(inbox: [row], removes: nil)
        #expect(detail.activeAsyncQuestion == nil)
        await inbox.open(try item("q", h))?.value
        #expect(detail.activeAsyncQuestion?.itemID == "q")
        detail.dismissAsyncQuestion("q", later: true)
        #expect(detail.activeAsyncQuestion == nil)
        row.state = .open
        row.version = 3
        h.domain.apply(inbox: [row], removes: nil)
        #expect(detail.activeAsyncQuestion?.itemID == "q")
        #expect(detail.asyncQuestionDrafts["q"]?.answers.first?.text == "Here")
        h.domain.apply(inbox: nil, removes: ["q"])
        #expect(detail.activeAsyncQuestion == nil)
        detail.reopenAsyncQuestion("q")
        h.domain.apply(.stateChanged(.disconnected))
        detail.dismissAsyncQuestion("q")
        #expect(detail.activeAsyncQuestion == nil)
        #expect(await sent(CoveOps.inboxDone.name, h).isEmpty)
    }

    @Test func aSlowPluginDecisionIsNeverTreatedAsAnUnsentAnswer() {
        #expect(CoveOps.pluginAnswer.timeoutMs > CoveOps.pluginCallTool.timeoutMs)
        #expect(InboxModel.decisionUncertain(CoveCallError.timedOut))
        #expect(InboxModel.decisionUncertain(CoveCallError.disconnected))
        #expect(!InboxModel.decisionUncertain(CoveCallError.notConnected))
    }

    @Test func aPluginRequestWithoutASessionUsesItsOwnDomainAndFrozenID() async throws {
        var row = entry("approval", .pending, waits: true)
        row.interactionKind = "plugin"
        row.preview = "Review message"
        let (h, inbox) = try await harness([row])
        let matter = try item("approval", h)
        #expect(matter.pluginRequest && matter.text == "Review message" && inbox.mark.todo == 1)
        let details = PluginApprovalResult(
            plugin: "Demo", title: "Review message", verb: "Write", blocks: [.text(.init(text: "first\nlast"))])
        try await h.server.reply(CoveOps.pluginApproval.name, with: details)
        try await h.server.reply(CoveOps.pluginAnswer.name, with: [String: String]())
        let card = try await inbox.approval(for: matter)
        #expect(card == details)
        inbox.edit(matter) { $0.reason = "Later" }
        #expect(await inbox.decide(matter, allow: false, card: card))
        let calls = await sent(CoveOps.pluginAnswer.name, h)
        #expect(calls.count == 1 && calls.first?["approval"]?.stringValue == "approval")
        #expect(calls.first?["reason"]?.stringValue == "Later" && calls.first?["arguments"] == nil)
    }

    private func plugin(_ id: String) -> InboxEntry {
        var row = entry(id, .pending, waits: true)
        row.interactionKind = "plugin"
        return row
    }

    private let choice = PluginApprovalResult(
        plugin: "Demo", title: "Invite Lee", verb: "Invite",
        blocks: [
            .choice(
                .init(
                    id: "slot", label: "Time", options: [.init(id: "a", label: "Fri"), .init(id: "b", label: "Mon")],
                    selected: ["a"]))
        ])

    @Test func aCardClosedHalfwayOpensAsItWasUntilItsRequestIsOver() async throws {
        let (h, inbox) = try await harness([plugin("a"), plugin("b")])
        let (a, b) = (try item("a", h), try item("b", h))
        inbox.openCard(a)
        inbox.edit(a) { $0.selections["slot"] = ["b"] }
        inbox.edit(a) { $0.reason = "Not Friday" }
        inbox.openCard(b)
        #expect(inbox.draft(of: b) == CardDraft())
        inbox.openCard(a)
        #expect(inbox.draft(of: a).selections == ["slot": ["b"]] && inbox.draft(of: a).revision == "Not Friday")
        h.domain.replaceInbox([plugin("b")], cursor: nil)
        inbox.openCard(b)
        #expect(inbox.draft(of: a) == CardDraft())
    }

    @Test func spacesAloneChangeNothingAndWhatIsWrittenIsNeverApproved() async throws {
        let (h, inbox) = try await harness([plugin("a")])
        let a = try item("a", h)
        try await h.server.reply(CoveOps.pluginAnswer.name, with: [String: String]())
        inbox.edit(a) { $0.reason = " Not Friday\n" }
        #expect(await inbox.decide(a, allow: true, card: choice) == false)
        #expect(await sent(CoveOps.pluginAnswer.name, h).isEmpty)
        inbox.edit(a) { $0.reason = " \n " }
        #expect(await inbox.decide(a, allow: true, card: choice))
        let call = await sent(CoveOps.pluginAnswer.name, h).first
        #expect(call?["allow"]?.boolValue == true && call?["reason"] == nil)
        #expect(call?["choices"]?["slot"]?.stringValue == "a")
    }

    @Test func aRefusedDecisionCanBeMadeAgainAndOneOnItsWayCannotBeChanged() async throws {
        let (h, inbox) = try await harness([plugin("a")])
        let a = try item("a", h)
        await h.server.reject(CoveOps.pluginAnswer.name, name: "internal")
        inbox.edit(a) { $0.reason = " Monday " }
        #expect(await inbox.decide(a, allow: false, card: choice) == false)
        #expect(!inbox.draft(of: a).sending && inbox.draft(of: a).failure?.details == "internal")
        try await h.server.reply(CoveOps.pluginAnswer.name, with: [String: String]())
        #expect(await inbox.decide(a, allow: false, card: choice))
        // The hub has it: until its row goes nothing on the card changes, and nothing is sent twice.
        inbox.edit(a) { $0.reason = "Tuesday" }
        #expect(inbox.draft(of: a).reason == " Monday ")
        #expect(await inbox.decide(a, allow: false, card: choice) == false)
        #expect(await sent(CoveOps.pluginAnswer.name, h).map { $0["reason"]?.stringValue } == ["Monday", "Monday"])
    }

    @Test func aDecisionWithoutAnAnswerStaysLockedUntilTheCardIsOpenedAgain() async throws {
        let (h, inbox) = try await harness([plugin("a")])
        let a = try item("a", h)
        try await h.server.reply(CoveOps.pluginAnswer.name, with: "unreadable")
        inbox.edit(a) { $0.reason = "Monday" }
        #expect(await inbox.decide(a, allow: false, card: choice) == false)
        #expect(inbox.draft(of: a).sending && inbox.draft(of: a).failure != nil)
        inbox.openCard(a)
        #expect(!inbox.draft(of: a).sending && inbox.draft(of: a).failure == nil)
        #expect(inbox.draft(of: a).revision == "Monday")
    }

    @Test func aCardWithoutAPreviewLeavesItsActionToTheApp() throws {
        let card = try JSONDecoder().decode(
            PluginApprovalResult.self,
            from: Data(#"{"plugin":"Demo","title":"Book","blocks":[{"kind":"text","text":"Room A"}]}"#.utf8))
        #expect(card.understood && card.verb == nil)
    }

    @Test func futureCardsCanOnlyBeDeclined() throws {
        let card = try JSONDecoder().decode(
            PluginApprovalResult.self,
            from: Data(#"{"plugin":"Mail","title":"New kind","verb":"Send","blocks":[{"kind":"future"}]}"#.utf8))
        #expect(!card.understood)
    }

    @Test func aRowThatIsTickedOffStaysToBeTakenBack() async throws {
        let (h, inbox) = try await harness([entry("a"), entry("b")])
        try await h.server.reply(
            CoveOps.inboxDone.name, with: InboxDoneResult(entry: entry("a", state: .done, version: 2)))
        try await h.server.reply(CoveOps.inboxRestore.name, with: InboxDoneResult(entry: entry("a", version: 3)))
        inbox.move(try item("a", h), to: .done)
        #expect(rows(inbox) == ["b", "(a)"] && inbox.mark.todo == 1, "At once, before the hub answers")
        // The hub no longer lists it; it can still be taken back, with the version it has by now.
        h.domain.replaceInbox([entry("b")], cursor: nil)
        #expect(rows(inbox) == ["b", "(a)"])
        inbox.undo(ScopedEntryID(domainID: h.domain.id, entryID: "a"))
        #expect(rows(inbox) == ["b", "a"] && inbox.mark.todo == 2)
        await answered(inbox)
        #expect(await sent(CoveOps.inboxDone.name, h).map { $0["version"]?.intValue } == [1])
        #expect(await sent(CoveOps.inboxRestore.name, h).map { $0["version"]?.intValue } == [2])
    }

    @Test func aCardTakesOnlyWhatItShowed() async throws {
        var row = entry("mail", .pending)
        row.request = "e3"
        row.event = .init(type: "mail", test: false, count: 3)
        let (h, inbox) = try await harness([row])
        let done = InboxDoneResult(entry: entry("part", .pending, state: .done, version: 1), remaining: row)
        try await h.server.reply(CoveOps.inboxDone.name, with: done)
        try await h.server.reply(
            CoveOps.inboxRestore.name, with: InboxDoneResult(entry: entry("part", .pending, version: 2)))
        // The card was opened at the second; a third has come since.
        inbox.move(
            try item("mail", h), to: .done,
            shown: .init(through: "e2", title: "Second", at: "2026-12-07T00:59:00.000Z", count: 2))
        #expect(rows(inbox) == ["mail", "(mail/e2)"])
        await answered(inbox)
        let call = await sent(CoveOps.inboxDone.name, h).first
        #expect(call?["entry"]?.stringValue == "mail" && call?["through"]?.stringValue == "e2")
        #expect(call?["version"] == nil)
        // Taken back it is an entry of its own.
        inbox.undo(ScopedEntryID(domainID: h.domain.id, entryID: "mail/e2"))
        h.domain.replaceInbox([row, entry("part", .pending, version: 2)], cursor: nil)
        await answered(inbox)
        let back = await sent(CoveOps.inboxRestore.name, h).first
        #expect(back?["entry"]?.stringValue == "part" && back?["version"]?.intValue == 1)
        #expect(Set(rows(inbox)) == ["mail", "part"])
    }

    @Test func leftAloneItGoesByItself() async throws {
        let (h, inbox) = try await harness([entry("a")])
        inbox.undoTime = .milliseconds(50)
        try await h.server.reply(
            CoveOps.inboxLater.name, with: InboxDoneResult(entry: entry("a", state: .later, version: 2)))
        inbox.move(try item("a", h), to: .later)
        #expect(rows(inbox) == ["(a)"])
        h.domain.replaceInbox([entry("a", state: .later, version: 2)], cursor: nil)
        await inbox.timer?.value
        #expect(inbox.moves.isEmpty && rows(inbox).isEmpty)
        inbox.tab = .later
        #expect(rows(inbox) == ["a"])
    }

    @Test func oneThatChangedMeanwhileIsNotTickedOff() async throws {
        let (h, inbox) = try await harness([entry("a")])
        await h.server.reject(CoveOps.inboxDone.name, name: "conflict")
        inbox.move(try item("a", h), to: .done)
        await answered(inbox)
        #expect(inbox.moves.isEmpty && inbox.failure == nil && rows(inbox) == ["a"], "The row shows what is new")
        await h.server.reject(CoveOps.inboxDone.name, name: "internal")
        inbox.move(try item("a", h), to: .done)
        await answered(inbox)
        #expect(inbox.failure != nil && rows(inbox) == ["a"])
    }

    /// Opened, an entry is looked at, however recent the session's own activity is.
    @Test func openingOneOnlyLooksAtIt() async throws {
        let (h, inbox) = try await harness([])
        h.domain.replaceInbox([entry("a", .pending, session: h.row.summary.id, waits: true)], cursor: nil)
        await inbox.open(try item("a", h))?.value
        #expect(
            await sent(CoveOps.sessionMarkSeen.name, h).contains { $0["session"]?.stringValue == h.row.summary.id })
        #expect(rows(inbox) == ["a"])
        #expect(await sent(CoveOps.inboxDone.name, h).isEmpty)
    }

    /// With an inbox the tabs of the topics and the sessions say nothing; the inbox counts for them.
    @Test func theInboxSaysWhatWaits() async throws {
        let (h, _) = try await harness([entry("a")])
        let store = h.coordinator.appStore
        #expect(store.hasInbox && store.calls == (0, 0))
        var hello = h.server.fixture.hello
        hello.modules = []
        h.domain.apply(.connected(hello))
        #expect(!store.hasInbox)
    }
}

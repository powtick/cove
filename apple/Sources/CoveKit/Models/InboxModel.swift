import AgentBridgeKit
import Foundation
import Observation

/// What was picked and written on a plugin request's card, and where sending it stands.
public struct CardDraft: Hashable, Sendable {
    public var selections: [String: [String]] = [:]
    public var reason = ""
    /// The decision is on its way, or went without an answer: nothing on the card changes any more.
    public internal(set) var sending = false
    public internal(set) var failure: PluginFailure?

    /// What to change, once more than spaces are written: then the card goes back instead of being approved or denied.
    public var revision: String? {
        let words = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? nil : words
    }
}

/// The inbox page (design/inbox.md): which part of it shows, and what was just ticked off or put off. A mark goes to
/// the entry's own hub at once; for a few seconds its row stays where it was, to be taken back.
@MainActor
@Observable
public final class InboxModel {
    var eventLaunch: [String: TaskAction.Create] = [:]
    /// By domain, plugin and what waits together.
    @ObservationIgnored private var eventDrafts: [[String]: EventDraft] = [:]
    public var notifiedApproval: ScopedEntryID?
    public var tab = InboxItem.Tab.todo
    /// The one source the page is narrowed to; nil for all.
    public var source: InboxItem.Source?
    /// The topics that are unfolded.
    public private(set) var unfolded: Set<ScopedTopicID> = []
    public private(set) var moves: InboxRules.Moves = [:]
    /// What the last mark was refused with.
    public var failure: SessionFailure?
    /// A card closed half-way opens again as it was left, until its request is over.
    private var drafts: [CardID: CardDraft] = [:]

    private struct CardID: Hashable {
        let entry: ScopedEntryID
        let request: String
        init(_ item: InboxItem) { (entry, request) = (item.id, item.request) }
    }

    @ObservationIgnored weak var coordinator: AppCoordinator?
    /// How long a row that was moved stays to be taken back.
    @ObservationIgnored var undoTime = Duration.seconds(5)
    /// What each entry came to with the last mark sent for it. What a card showed of one becomes an entry of its own
    /// where more came in the meantime.
    struct Marked: Sendable {
        let id: String
        let version: Int
    }
    @ObservationIgnored private(set) var sent: [ScopedEntryID: Task<Marked?, Never>] = [:]
    /// Takes the row that was moved last away.
    @ObservationIgnored private(set) var timer: Task<Void, Never>?
    @ObservationIgnored private var turn = 0
    #if DEBUG
        /// Takes the marks of the sample data, which has no hub.
        @ObservationIgnored public var sampleEvents: EventFixture?
        @ObservationIgnored public var sampleCards: [String: PluginApprovalResult] = [:]
        /// Answers with the entry that was marked.
        @ObservationIgnored public var sample: ((InboxItem, InboxMove.Target, _ through: String?) -> String)?

        public func showSampleConversation(_ turns: [TimelineTurn], in model: SessionDetailModel) {
            model.turns = turns
        }
    #endif

    public init() {}

    public func approval(for item: InboxItem) async throws(PluginFailure) -> PluginApprovalResult {
        #if DEBUG
            if let sample = sampleCards[item.request] { return sample }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else {
            throw PluginFailure(CoveCallError.notConnected)
        }
        do {
            return try await client.call(CoveOps.pluginApproval, .init(approval: item.request))
        } catch { throw PluginFailure(error) }
    }

    public func draft(of item: InboxItem) -> CardDraft { drafts[CardID(item)] ?? CardDraft() }

    /// Changes what is picked or written, while it is not on its way.
    public func edit(_ item: InboxItem, _ change: (inout CardDraft) -> Void) {
        var draft = draft(of: item)
        guard !draft.sending else { return }
        change(&draft)
        drafts[CardID(item)] = draft
    }

    /// What was written on an event's card before, or an empty one. What was handed over leaves nothing to go on with,
    /// and what belongs to a domain that was left goes.
    func eventDraft(_ key: [String], in domain: String) -> EventDraft {
        if let draft = eventDrafts[key], draft.sent == nil { return draft }
        guard let coordinator else { preconditionFailure("the inbox has its coordinator before a card opens") }
        let joined = Set(coordinator.appStore.domains.map(\.id))
        eventDrafts = eventDrafts.filter { joined.contains($0.key.first ?? "") && $0.value.sent == nil }
        let draft = EventDraft(coordinator: coordinator, domain: domain)
        eventDrafts[key] = draft
        return draft
    }

    /// An attempt that came to no answer is not held against the next one; what belongs to requests that are over goes.
    public func openCard(_ item: InboxItem) {
        let left = Set(items.map(CardID.init))
        drafts = drafts.filter { left.contains($0.key) }
        guard draft(of: item).failure != nil else { return }
        drafts[CardID(item)]?.failure = nil
        drafts[CardID(item)]?.sending = false
    }

    /// Sends the decision once. True when the hub has it.
    public func decide(_ item: InboxItem, allow: Bool, card: PluginApprovalResult) async -> Bool {
        var draft = draft(of: item)
        guard !draft.sending, !allow || (card.ready(draft.selections) && draft.revision == nil) else { return false }
        draft.sending = true
        draft.failure = nil
        drafts[CardID(item)] = draft
        do {
            try await answer(item, allow: allow, reason: draft.revision, card: card, selections: draft.selections)
            return true
        } catch {
            drafts[CardID(item)]?.sending = Self.decisionUncertain(error)
            drafts[CardID(item)]?.failure = PluginFailure(error)
            return false
        }
    }

    /// A lost answer can follow a committed tool call. Keep that decision locked until the inbox refreshes.
    public static func decisionUncertain(_ error: Error) -> Bool {
        guard let call = error as? CoveCallError else { return false }
        switch call.presentation {
        case .timedOut, .disconnected, .unreadableResponse: return true
        default: return false
        }
    }

    private func answer(
        _ item: InboxItem, allow: Bool, reason: String?, card: PluginApprovalResult, selections: [String: [String]]
    ) async throws {
        #if DEBUG
            if sampleCards[item.request] != nil, let sample {
                _ = sample(item, .done, nil)
                return
            }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else { throw CoveCallError.notConnected }
        var choices: JSONObject = [:]
        if allow {
            for block in card.blocks {
                if case .choice(let c) = block {
                    let ids = selections[c.id] ?? c.selected
                    choices[c.id] = c.multi == true ? .array(ids.map { .string($0) }) : .string(ids.first ?? "")
                }
            }
        }
        _ = try await client.call(
            CoveOps.pluginAnswer,
            .init(
                approval: item.request, allow: allow, reason: allow ? nil : reason,
                choices: choices.isEmpty ? nil : choices))
    }

    private var items: [InboxItem] { coordinator?.appStore.inboxItems ?? [] }

    public var page: InboxPage {
        InboxRules.page(items, tab: tab, source: source, scope: coordinator?.appStore.scopeID, moves: moves)
    }

    /// What the icon shows, over every domain.
    public var mark: (todo: Int, unread: Bool) { InboxRules.mark(items, moves) }

    /// A topic's rows fold away behind its line, or come out again.
    public func fold(_ topic: ScopedTopicID) {
        if unfolded.remove(topic) == nil { unfolded.insert(topic) }
    }

    /// Ticks an entry off, puts it off, or takes one that was put off back among the others.
    public func move(_ item: InboxItem, to target: InboxMove.Target) {
        send(InboxMove(item: item, to: target), target)
    }

    func moveQuestion(_ item: InboxItem, to target: InboxMove.Target, failed: @escaping (SessionFailure) -> Void) {
        send(InboxMove(item: item, to: target), target, failed: failed)
    }

    /// What an event's card showed of its entry, from the latest event it had.
    struct Glimpse {
        let through: String
        let title: String
        let at: String
        let count: Int
    }

    /// From its card, only what that showed: where more came since, that stays on the row, and what was shown leaves as a
    /// row of its own.
    func move(_ item: InboxItem, to target: InboxMove.Target, shown: Glimpse) {
        guard target != .open else { return move(item, to: target) }
        let part = item.request == shown.through ? item : item.part(shown)
        send(InboxMove(item: part, to: target), target, card: (item, shown.through))
    }

    /// Takes a move back while its row is still there.
    public func undo(_ id: ScopedEntryID) {
        guard var move = moves[id], !move.back else { return }
        move.back = true
        send(move, move.item.place == .later ? .later : .open)
    }

    private func send(
        _ move: InboxMove, _ target: InboxMove.Target, card: (of: InboxItem, through: String)? = nil,
        failed: ((SessionFailure) -> Void)? = nil
    ) {
        let (item, id) = (move.item, move.item.id)
        turn += 1
        var move = move
        move.turn = turn
        moves[id] = move
        failure = nil
        let before = sent[id]
        let run = Task { [weak self] () -> Marked? in
            let last = await before?.value
            do {
                let marked =
                    if let card {
                        try await self?.mark(card.of, .init(id: card.of.id.entryID, version: 0), target, card.through)
                    } else {
                        try await self?.mark(
                            item,
                            .init(
                                id: last?.id ?? item.id.entryID, version: max(item.version, last?.version ?? 0)),
                            target)
                    }
                // What a card showed is back as an entry of its own: that one is the row now.
                if move.back, let marked, marked.id != item.id.entryID { self?.forget(move) }
                return marked ?? last
            } catch {
                self?.refused(move, error, failed)
                return last
            }
        }
        sent[id] = run
        timer = Task { [weak self, undoTime] in
            if item.asyncQuestion { _ = await run.value }
            try? await Task.sleep(for: undoTime)
            self?.forget(move)
        }
    }

    /// Marks an entry as the user saw it, or as its card showed it: up to the event `through`.
    private func mark(
        _ item: InboxItem, _ seen: Marked, _ target: InboxMove.Target, _ through: String? = nil
    ) async throws -> Marked {
        #if DEBUG
            if let sample {
                return .init(id: sample(item, target, through), version: seen.version + 1)
            }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else { throw CoveCallError.notConnected }
        let version = through == nil ? seen.version : nil
        let entry =
            switch target {
            case .done:
                try await client.call(
                    CoveOps.inboxDone, .init(entry: seen.id, version: version, through: through)
                ).entry
            case .later:
                try await client.call(
                    CoveOps.inboxLater, .init(entry: seen.id, version: version, through: through)
                ).entry
            case .open:
                try await client.call(CoveOps.inboxRestore, .init(entry: seen.id, version: seen.version)).entry
            }
        return .init(id: entry.id, version: entry.version)
    }

    /// One that came too late (the entry changed, or is over) leaves it as the hub has it: the row shows what is new.
    private func refused(_ move: InboxMove, _ error: any Error, _ failed: ((SessionFailure) -> Void)?) {
        guard moves[move.item.id]?.turn == move.turn else { return }
        forget(move)
        guard SessionFailure.rpcError(error)?.matches(.conflict) != true else { return }
        let reason = SessionFailure(action: .changeTopic, error: error, machine: "")
        if let failed { failed(reason) } else { failure = reason }
    }

    private func forget(_ move: InboxMove) {
        guard moves[move.item.id]?.turn == move.turn else { return }
        moves[move.item.id] = nil
        sent[move.item.id] = nil
    }

    /// The user opened an entry: it is looked at, and its session's page goes to what it is about.
    @discardableResult
    public func open(_ item: InboxItem) -> Task<Void, Never>? {
        guard let coordinator, let session = item.session else { return nil }
        let receipt =
            item.waits
            ? TimelineReceipt.identifier(request: item.request, occurrence: item.occurrence) : nil
        let detail = coordinator.detailModel(for: session)
        detail?.openFromPush(rootAgent: item.rootAgent, receiptID: receipt)
        if item.asyncQuestion { detail?.reopenAsyncQuestion(item.request) }
        guard !item.seen, let client = coordinator.client(for: session.domainID) else { return nil }
        let seen = max(Date(), item.date)
        return Task {
            _ = try? await client.call(
                CoveOps.sessionMarkSeen, .init(session: session.sessionID, seenAt: .init(seen)))
        }
    }
}

extension PluginApprovalResult {
    public var understood: Bool {
        !blocks.contains {
            if case .unknown = $0 { return true }
            return false
        }
    }
    public func ready(_ selections: [String: [String]]) -> Bool {
        understood
            && blocks.allSatisfy {
                guard case .choice(let c) = $0 else { return true }
                return (selections[c.id] ?? c.selected).count >= (c.minimum ?? (c.multi == true ? 0 : 1))
            }
    }
}

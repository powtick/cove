import AgentBridgeKit
import Foundation
import Observation

/// The inbox page (design/inbox.md): which part of it shows, and what was just ticked off or put off. A mark goes to
/// the entry's own hub at once; for a few seconds its row stays where it was, to be taken back.
@MainActor
@Observable
public final class InboxModel {
    var eventLaunch: [String: TaskAction.Create] = [:]
    public var notifiedApproval: ScopedEntryID?
    public var tab = InboxItem.Tab.todo
    /// The one source the page is narrowed to; nil for all.
    public var source: InboxItem.Source?
    /// The topics that are unfolded.
    public private(set) var unfolded: Set<ScopedTopicID> = []
    public private(set) var moves: InboxRules.Moves = [:]
    /// What the last mark was refused with.
    public var failure: SessionFailure?

    @ObservationIgnored weak var coordinator: AppCoordinator?
    /// How long a row that was moved stays to be taken back.
    @ObservationIgnored var undoTime = Duration.seconds(5)
    /// The version each entry has after the last mark sent for it.
    @ObservationIgnored private(set) var sent: [ScopedEntryID: Task<Int?, Never>] = [:]
    /// Takes the row that was moved last away.
    @ObservationIgnored private(set) var timer: Task<Void, Never>?
    @ObservationIgnored private var turn = 0
    #if DEBUG
        /// Takes the marks of the sample data, which has no hub.
        @ObservationIgnored public var sampleEvents: EventFixture?
        @ObservationIgnored public var sampleCards: [String: PluginApprovalResult] = [:]
        @ObservationIgnored public var sample: ((InboxItem, InboxMove.Target) -> Void)?

        public func showSampleConversation(_ turns: [TimelineTurn], in model: SessionDetailModel) {
            model.turns = turns
        }
    #endif

    public init() {}

    public func approval(for item: InboxItem) async throws -> PluginApprovalResult {
        #if DEBUG
            if let sample = sampleCards[item.request] { return sample }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else { throw CoveCallError.notConnected }
        return try await client.call(CoveOps.pluginApproval, .init(approval: item.request))
    }

    /// A lost answer can follow a committed tool call. Keep that decision locked until the inbox refreshes.
    public static func decisionUncertain(_ error: Error) -> Bool {
        guard let call = error as? CoveCallError else { return false }
        switch call.presentation {
        case .timedOut, .disconnected, .unreadableResponse: return true
        default: return false
        }
    }

    public func answer(
        _ item: InboxItem, allow: Bool, reason: String, card: PluginApprovalResult? = nil,
        selections: [String: [String]] = [:]
    ) async throws {
        #if DEBUG
            if sampleCards[item.request] != nil, let sample {
                sample(item, .done)
                return
            }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else { throw CoveCallError.notConnected }
        var choices: JSONObject = [:]
        if allow, let card {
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
                approval: item.request, allow: allow, reason: allow || reason.isEmpty ? nil : reason,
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

    /// Takes a move back while its row is still there.
    public func undo(_ id: ScopedEntryID) {
        guard var move = moves[id], !move.back else { return }
        move.back = true
        send(move, move.item.place == .later ? .later : .open)
    }

    private func send(_ move: InboxMove, _ target: InboxMove.Target) {
        let (item, id) = (move.item, move.item.id)
        turn += 1
        var move = move
        move.turn = turn
        moves[id] = move
        failure = nil
        let before = sent[id]
        let run = Task { [weak self] () -> Int? in
            let known = await before?.value ?? 0
            do {
                return try await self?.mark(item, version: max(item.version, known), target)
            } catch {
                self?.refused(move, error)
                return nil
            }
        }
        sent[id] = run
        timer = Task { [weak self, undoTime] in
            try? await Task.sleep(for: undoTime)
            self?.forget(move)
        }
    }

    /// The version the entry has then.
    private func mark(_ item: InboxItem, version: Int, _ target: InboxMove.Target) async throws -> Int {
        #if DEBUG
            if let sample {
                sample(item, target)
                return version + 1
            }
        #endif
        guard let client = coordinator?.client(for: item.id.domainID) else { throw CoveCallError.notConnected }
        let entry = item.id.entryID
        switch target {
        case .done: return try await client.call(CoveOps.inboxDone, .init(entry: entry, version: version)).entry.version
        case .later:
            return try await client.call(CoveOps.inboxLater, .init(entry: entry, version: version)).entry.version
        case .open:
            return try await client.call(CoveOps.inboxRestore, .init(entry: entry, version: version)).entry.version
        }
    }

    /// One that came too late (the entry changed, or is over) leaves it as the hub has it: the row shows what is new.
    private func refused(_ move: InboxMove, _ error: any Error) {
        forget(move)
        guard SessionFailure.rpcError(error)?.matches(.conflict) != true else { return }
        failure = SessionFailure(action: .changeTopic, error: error, machine: "")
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
        coordinator.detailModel(for: session)?.openFromPush(rootAgent: item.rootAgent, receiptID: receipt)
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

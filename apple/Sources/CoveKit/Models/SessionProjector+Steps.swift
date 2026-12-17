import AgentBridgeKit
import Foundation

extension SessionProjector {
    /// Projects the single latest active step checklist from `session.todos` (outside pagination),
    /// with fallback to the latest completed `todo` tool call in an active turn.
    static func projectStepChecklist(snapshot: SessionSnapshot) -> StepChecklistProjection? {
        let openTurns = Set(snapshot.interactions.filter(\.state.isOpen).map(\.turn))
        let turnsByID = Dictionary(snapshot.turns.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })

        if let todos = snapshot.session.todos {
            guard !todos.entries.isEmpty else { return nil }
            let ownerTurnID = todos.turn ?? snapshot.items.first(where: { $0.id == todos.item })?.turn
            if isStepOwnerEnded(
                snapshot: snapshot, ownerTurnID: ownerTurnID, turnsByID: turnsByID, openTurns: openTurns)
            {
                return nil
            }
            return buildStepChecklist(entries: todos.entries, itemID: todos.item, turnID: ownerTurnID)
        }

        // Fallback when bridge did not populate `session.todos`: latest successful `todo` call in an active turn.
        guard let lastTurn = snapshot.turns.last, !isTurnTerminal(lastTurn, openTurns: openTurns) else { return nil }
        let items = snapshot.items
            .filter { $0.hidden != true && $0.parent == nil && $0.actor.kind != .subagent && $0.turn == lastTurn.id }
            .sorted { $0.pos < $1.pos }
        for item in items.reversed() {
            guard case .toolCall(let call) = item.body, call.status == .completed else { continue }
            guard
                let todoEntries = call.content?.compactMap({ part -> [TodoEntry]? in
                    if case .todo(let entries) = part { return entries }
                    return nil
                }).first
            else { continue }
            guard !todoEntries.isEmpty else { return nil }
            return buildStepChecklist(entries: todoEntries, itemID: item.id, turnID: lastTurn.id)
        }
        return nil
    }

    private static func isTurnTerminal(_ turn: Turn, openTurns: Set<String>) -> Bool {
        if openTurns.contains(turn.id) { return false }
        switch turn.status {
        case .completed, .interrupted, .failed: return true
        case .unknown: return turn.endedAt != nil
        case .running: return false
        default: return turn.endedAt != nil
        }
    }

    private static func isStepOwnerEnded(
        snapshot: SessionSnapshot,
        ownerTurnID: String?,
        turnsByID: [String: Turn],
        openTurns: Set<String>
    ) -> Bool {
        if snapshot.session.archivedAt != nil || snapshot.session.state.presence == .exited { return true }
        if let ownerTurnID {
            if let owned = turnsByID[ownerTurnID] { return isTurnTerminal(owned, openTurns: openTurns) }
            if snapshot.session.state.turn == ownerTurnID { return false }
            return !snapshot.turns.isEmpty
        }
        return !snapshot.turns.isEmpty && snapshot.turns.allSatisfy { isTurnTerminal($0, openTurns: openTurns) }
    }

    private static func buildStepChecklist(
        entries: [TodoEntry],
        itemID: String,
        turnID: String?
    ) -> StepChecklistProjection? {
        let mapped = entries.enumerated().map { idx, entry in
            TimelineTodoEntry(
                id: entry.id ?? "\(itemID)-step-\(idx)",
                text: entry.text,
                status: mapTodoStatus(entry.status),
                activeText: entry.activeText
            )
        }
        let currentIndex =
            mapped.firstIndex(where: { $0.status == .inProgress })
            ?? mapped.firstIndex(where: { $0.status == .pending })
        guard let currentIndex else { return nil }
        let completedCount = mapped.filter { $0.status == .completed }.count
        return StepChecklistProjection(
            itemID: itemID,
            turnID: turnID,
            entries: mapped,
            completedCount: completedCount,
            currentIndex: currentIndex
        )
    }
}

import Foundation

/// A single stable identity space across confirmed turns and pending messages (`design/components.md` §6).
///
/// Confirmed turns keep their authoritative order and original indices. Failed or unconfirmed pending
/// messages stay in timeline order where they were sent relative to later turns, while in-flight sends
/// remain at the end. When no pending message carries a failure, indexing takes a zero-allocation fast path
/// directly over the turns and messages arrays.
public struct TimelineRows: RandomAccessCollection, Sendable {
    private enum Entry: Sendable {
        case turn(Int)
        case pending(Int)
    }

    private struct PlacedFailure {
        let slot: Int
        let index: Int
        let date: Date?
    }

    private let turns: [TimelineTurn]
    private let messages: [SendingMessageProjection]
    private let entries: [Entry]?

    public init(turns: [TimelineTurn], messages: [SendingMessageProjection]) {
        self.turns = turns
        self.messages = messages
        self.entries = Self.mergedEntries(turns: turns, messages: messages)
    }

    public var startIndex: Int { 0 }
    public var endIndex: Int { turns.count + messages.count }

    public subscript(index: Int) -> Row {
        if let entries {
            switch entries[index] {
            case .turn(let turnIndex):
                return .turn(turnIndex, turns[turnIndex])
            case .pending(let messageIndex):
                return .pending(messages[messageIndex])
            }
        }
        return index < turns.count ? .turn(index, turns[index]) : .pending(messages[index - turns.count])
    }

    /// The stable row identity at the very end of the timeline, where the tail attaches.
    public var lastRowID: String? {
        last?.id
    }

    /// Whether the final visible timeline row is a failed or unconfirmed pending message.
    ///
    /// Historical failures placed above a newer running turn return `false` so the Working row still appears
    /// below the live turn; a latest failed send returns `true` so Working yields to the send error.
    public var endsWithFailure: Bool {
        guard case .pending(let message) = last else { return false }
        return message.failure != nil
    }

    /// The turn position used to restore reading history for a visible row.
    ///
    /// For a turn row, returns that turn's position. For a pending row, prefers the preceding turn's position
    /// (falling back to the following turn's position) so reopening a session loads enough history to keep
    /// the bubble in its surrounding context without over-fetching past it.
    public func anchorTurnPosition(forRowID id: String) -> Int? {
        guard let rowIndex = firstIndex(where: { $0.id == id }) else { return nil }
        if case .turn(_, let turn) = self[rowIndex] {
            return turn.position
        }
        for index in stride(from: rowIndex - 1, through: startIndex, by: -1) {
            if case .turn(_, let turn) = self[index], let position = turn.position {
                return position
            }
        }
        for index in (rowIndex + 1)..<endIndex {
            if case .turn(_, let turn) = self[index], let position = turn.position {
                return position
            }
        }
        return nil
    }

    public enum Row: Identifiable, Sendable {
        case turn(Int, TimelineTurn)
        case pending(SendingMessageProjection)

        public var id: String {
            switch self {
            case .turn(_, let turn): turn.scrollID
            case .pending(let message): message.scrollID
            }
        }
    }

    private static func mergedEntries(turns: [TimelineTurn], messages: [SendingMessageProjection]) -> [Entry]? {
        // Zero-allocation fast path: empty pending list or only in-flight sends keep turns then messages.
        guard messages.contains(where: { $0.failure != nil }) else {
            return nil
        }

        var failed: [(index: Int, date: Date?)] = []
        var inFlight: [Int] = []
        var hasDatedFailure = false
        for (index, message) in messages.enumerated() {
            if message.failure != nil {
                let date = TimeFormatter.parseISO8601(message.timestampISO)
                if date != nil { hasDatedFailure = true }
                failed.append((index, date))
            } else {
                inFlight.append(index)
            }
        }

        let turnDates: [Date?] = hasDatedFailure ? turns.map(timestamp(for:)) : []
        var placed: [PlacedFailure] = []
        placed.reserveCapacity(failed.count)
        for item in failed {
            let slot: Int
            if let date = item.date {
                slot =
                    turnDates.firstIndex { turnDate in
                        guard let turnDate else { return false }
                        return turnDate > date
                    } ?? turns.count
            } else {
                slot = turns.count
            }
            placed.append(PlacedFailure(slot: slot, index: item.index, date: item.date))
        }

        placed.sort { lhs, rhs in
            if lhs.slot != rhs.slot { return lhs.slot < rhs.slot }
            return comesBefore(lhs, rhs)
        }

        // Skip building the merged index table when every failure already sits at the tail in leading order.
        if let firstSlot = placed.first?.slot, firstSlot == turns.count,
            placed.enumerated().allSatisfy({ $0.offset == $0.element.index })
        {
            return nil
        }

        var result: [Entry] = []
        result.reserveCapacity(turns.count + messages.count)
        var nextFailure = 0
        for turnIndex in turns.indices {
            while nextFailure < placed.count, placed[nextFailure].slot == turnIndex {
                result.append(.pending(placed[nextFailure].index))
                nextFailure += 1
            }
            result.append(.turn(turnIndex))
        }
        while nextFailure < placed.count {
            result.append(.pending(placed[nextFailure].index))
            nextFailure += 1
        }
        for index in inFlight {
            result.append(.pending(index))
        }
        return result
    }

    private static func comesBefore(_ lhs: PlacedFailure, _ rhs: PlacedFailure) -> Bool {
        switch (lhs.date, rhs.date) {
        case (let a?, let b?) where a != b:
            return a < b
        case (_?, nil):
            return true
        case (nil, _?):
            return false
        default:
            return lhs.index < rhs.index
        }
    }

    private static func timestamp(for turn: TimelineTurn) -> Date? {
        if case .userMessage(_, _, _, _, let iso, _) = turn.items.first,
            let date = TimeFormatter.parseISO8601(iso)
        {
            return date
        }
        if let date = TimeFormatter.parseISO8601(turn.startedAtISO) {
            return date
        }
        for item in turn.items {
            if case .userMessage(_, _, _, _, let iso, _) = item,
                let date = TimeFormatter.parseISO8601(iso)
            {
                return date
            }
        }
        return nil
    }
}

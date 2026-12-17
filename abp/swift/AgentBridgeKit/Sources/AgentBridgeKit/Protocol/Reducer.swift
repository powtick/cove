extension InteractionState {
    /// Whether the interaction still waits for an answer (`pending` or `resolving`).
    public var isOpen: Bool { self == .pending || self == .resolving }
}

extension InputState {
    /// Whether the input is over: `delivered`, `failed` or `cancelled`.
    public var isFinal: Bool { self == .delivered || self == .failed || self == .cancelled }
}

extension PendingInput {
    /// A failed prompt stays in the snapshot while an explicit retry is available.
    public var isFinal: Bool { state.isFinal && retryable != true }
}

extension Cursor: Comparable {
    /// Compares the epoch first, then the seq.
    public static func < (a: Cursor, b: Cursor) -> Bool {
        a.epoch != b.epoch ? a.epoch < b.epoch : a.seq < b.seq
    }
}

/// What applying a numbered event did.
public enum ApplyResult: Hashable, Sendable {
    /// The next event: the new state.
    case applied(SessionSnapshot)
    /// Already applied: nothing changed.
    case duplicate
    /// Events are missing: subscribe again after the local cursor.
    case gap(expected: Cursor, got: Cursor)
    /// The event belongs to another epoch: subscribe again without a cursor. It is never a
    /// duplicate, whatever its `seq`.
    case epochChanged(expected: Int, got: Int)
}

/// Something kept once per `id`.
protocol Identified {
    var id: String { get }
}

/// Something sorted by `pos` and kept once per `id`.
protocol Positioned: Identified {
    var pos: Int { get }
}

extension Turn: Positioned {}
extension Item: Positioned {}
extension Interaction: Identified {}
extension PendingInput: Identified {}

extension Array where Element: Positioned {
    /// Inserts by `pos` (after entries with the same `pos`), replacing an entry with the same id.
    func upserting(_ value: Element) -> [Element] {
        var out = filter { $0.id != value.id }
        var at = out.count
        while at > 0, out[at - 1].pos > value.pos { at -= 1 }
        out.insert(value, at: at)
        return out
    }

    /// Adds a page of entries in one pass: those not there yet, and those that `replaces` says
    /// replace an entry with the same id. The result is what upserting the page's entries one by
    /// one gives, without its cost, which grows with the list for every entry.
    func merging(_ page: [Element], replaces: (Element, Element) -> Bool) -> [Element] {
        if page.isEmpty { return self }
        // One pass over the list: the entries the page names (a page is small, the list may be
        // long), and whether it is in order.
        let named = Set(page.map(\.id))
        var current: [String: Element] = [:]
        var ordered = true
        for (i, entry) in enumerated() {
            if named.contains(entry.id), current[entry.id] == nil { current[entry.id] = entry }
            if i > 0, self[i - 1].pos > entry.pos { ordered = false }
        }
        // What goes in, in the order it would have been upserted (an entry upserted again moves to the end).
        var incoming: [String: Element] = [:]
        var order: [String] = []
        for value in page {
            if let known = incoming[value.id] ?? current[value.id], !replaces(value, known) { continue }
            if incoming[value.id] != nil { order.removeAll { $0 == value.id } }
            incoming[value.id] = value
            order.append(value.id)
        }
        if incoming.isEmpty { return self }
        guard ordered else {
            // Not ordered by pos (never the case for a bridge's lists): one by one.
            return order.reduce(self) { $0.upserting(incoming[$1]!) }
        }
        // The kept entries and the page's, merged by pos in one pass.
        let added = order.enumerated()
            .map { (order: $0.offset, value: incoming[$0.element]!) }
            .sorted { $0.value.pos != $1.value.pos ? $0.value.pos < $1.value.pos : $0.order < $1.order }
        var out: [Element] = []
        out.reserveCapacity(count + added.count)
        var next = 0
        for entry in self where incoming[entry.id] == nil {
            // An entry of the page goes after the kept entries whose pos is not greater (the rule of `upserting`).
            while next < added.count, added[next].value.pos < entry.pos {
                out.append(added[next].value)
                next += 1
            }
            out.append(entry)
        }
        out.append(contentsOf: added[next...].map(\.value))
        return out
    }
}

/// Where each entry of a list is, by id, and whether the list is in `pos` order.
private struct ListIndex: Sendable {
    var at: [String: Int] = [:]
    /// In `pos` order (a bridge's lists always are): then the next entry alone says whether an
    /// entry upserted again stays where it is. Always true for lists without `pos`.
    var sorted = true

    init<T: Identified>(_ list: [T]) {
        at.reserveCapacity(list.count)
        for (i, entry) in list.enumerated() where at[entry.id] == nil { at[entry.id] = i }
    }

    init<T: Positioned>(positioned list: [T]) {
        self.init(list)
        sorted = zip(list, list.dropFirst()).allSatisfy { $0.pos <= $1.pos }
    }

    /// Adds an entry at the end.
    static func append<T: Identified>(_ value: T, to list: inout [T], _ index: inout ListIndex) {
        index.at[value.id] = list.count
        list.append(value)
    }

    /// Removes the entry at `i`; those after it move up.
    static func remove<T: Identified>(at i: Int, from list: inout [T], _ index: inout ListIndex) {
        index.at[list[i].id] = nil
        list.remove(at: i)
        for k in i..<list.count { index.at[list[k].id] = k }
    }

    /// Replaces the entry at `i`, which keeps its place whatever its `pos` (a turn updated).
    static func replace<T: Positioned>(at i: Int, with value: T, in list: inout [T], _ index: inout ListIndex) {
        list[i] = value
        if index.sorted, (i > 0 && list[i - 1].pos > value.pos) || (i + 1 < list.count && list[i + 1].pos < value.pos) { index.sorted = false }
    }

    /// Upserts by `pos` as ``Array/upserting(_:)`` does: after the entries whose `pos` is not
    /// greater, replacing the entry at `existing`; in place when it would stay where it is.
    static func upsert<T: Positioned>(_ value: T, existing: Int?, in list: inout [T], _ index: inout ListIndex) {
        if let i = existing {
            var stays = i == 0 || list[i - 1].pos <= value.pos
            // Every entry after it must have a greater pos; in a list in order the next one says it.
            let end = index.sorted ? Swift.min(list.count, i + 2) : list.count
            var k = i + 1
            while stays, k < end {
                if list[k].pos <= value.pos { stays = false }
                k += 1
            }
            if stays {
                list[i] = value
                return
            }
            remove(at: i, from: &list, &index)
        }
        var at = list.count
        while at > 0, list[at - 1].pos > value.pos { at -= 1 }
        list.insert(value, at: at)
        for n in at..<list.count { index.at[list[n].id] = n }
    }
}

/// A snapshot kept up to date event by event, for an engine that applies many events to one
/// session: the lists change in place, found through an index by id, so an event costs the same
/// whatever the length of the timeline (an entry added after the others, the usual case, or one
/// replaced). ``snapshot`` shares its lists with the draft; a snapshot a caller keeps is never
/// changed: the draft's next change of a list copies that list first (value semantics). The rules
/// are those of ``SessionSnapshot/applying(_:)`` and ``SessionSnapshot/reducing(_:)``, which use
/// a draft for one event.
public struct SnapshotDraft: Sendable {
    /// The draft as a snapshot.
    public private(set) var snapshot: SessionSnapshot
    /// Indexes of the lists by id, each built the first time it is needed.
    private var turnIndex: ListIndex?
    private var itemIndex: ListIndex?
    private var interactionIndex: ListIndex?
    private var inputIndex: ListIndex?

    public init(_ snapshot: SessionSnapshot) {
        self.snapshot = snapshot
    }

    /// Where the draft stands.
    public var cursor: Cursor { snapshot.cursor }

    /// A pending input, by id.
    public mutating func input(_ id: String) -> PendingInput? {
        inputAt(id).map { snapshot.inputs[$0] }
    }

    /// An item of the loaded timeline, by id.
    public mutating func item(_ id: String) -> Item? {
        itemAt(id).map { snapshot.items[$0] }
    }

    /// Applies a numbered event as ``SessionSnapshot/applying(_:)`` does; on `applied` the draft
    /// has changed.
    public mutating func apply(_ envelope: EventEnvelope) -> ApplyResult {
        let cursor = snapshot.cursor
        if envelope.epoch != cursor.epoch { return .epochChanged(expected: cursor.epoch, got: envelope.epoch) }
        if envelope.seq <= cursor.seq { return .duplicate }
        if envelope.seq > cursor.seq + 1 {
            return .gap(expected: Cursor(epoch: cursor.epoch, seq: cursor.seq + 1), got: Cursor(epoch: cursor.epoch, seq: envelope.seq))
        }
        reduce(envelope.event)
        snapshot.cursor = Cursor(epoch: cursor.epoch, seq: envelope.seq)
        return .applied(snapshot)
    }

    /// Applies one event regardless of numbering, as ``SessionSnapshot/reducing(_:)`` does;
    /// returns whether anything changed.
    @discardableResult
    public mutating func reduce(_ event: Event) -> Bool {
        switch event {
        case .sessionUpdated(let patch):
            snapshot.session = snapshot.session.applying(patch)
        case .turnStarted(let turn):
            let i = turnAt(turn.id)
            ListIndex.upsert(turn, existing: i, in: &snapshot.turns, &turnIndex!)
        case .turnUpdated(let turn):
            guard let i = turnAt(turn.id) else { return false }
            ListIndex.replace(at: i, with: turn, in: &snapshot.turns, &turnIndex!)
        case .itemAdded(let item), .itemUpdated(let item):
            let i = itemAt(item.id)
            if let i {
                guard item.rev > snapshot.items[i].rev else { return false }
            } else if turnAt(item.turn) == nil {
                return false
            }
            ListIndex.upsert(item, existing: i, in: &snapshot.items, &itemIndex!)
        case .interactionOpened(let interaction), .interactionUpdated(let interaction):
            if let i = interactionAt(interaction.id) {
                guard interaction.rev > snapshot.interactions[i].rev else { return false }
                snapshot.interactions[i] = interaction
            } else {
                guard turnAt(interaction.turn) != nil || interaction.state.isOpen else { return false }
                ListIndex.append(interaction, to: &snapshot.interactions, &interactionIndex!)
            }
        case .inputUpdated(let input):
            let i = inputAt(input.id)
            if let i, input.rev <= snapshot.inputs[i].rev { return false }
            if input.isFinal {
                guard let i else { return false }
                ListIndex.remove(at: i, from: &snapshot.inputs, &inputIndex!)
            } else if let i {
                snapshot.inputs[i] = input
            } else {
                ListIndex.append(input, to: &snapshot.inputs, &inputIndex!)
            }
        case .filtered, .unknown:
            return false
        }
        return true
    }

    // Where an entry is, through its list's index (built here the first time).

    private mutating func turnAt(_ id: String) -> Int? {
        if turnIndex == nil { turnIndex = ListIndex(positioned: snapshot.turns) }
        return turnIndex!.at[id]
    }

    private mutating func itemAt(_ id: String) -> Int? {
        if itemIndex == nil { itemIndex = ListIndex(positioned: snapshot.items) }
        return itemIndex!.at[id]
    }

    private mutating func interactionAt(_ id: String) -> Int? {
        if interactionIndex == nil { interactionIndex = ListIndex(snapshot.interactions) }
        return interactionIndex!.at[id]
    }

    private mutating func inputAt(_ id: String) -> Int? {
        if inputIndex == nil { inputIndex = ListIndex(snapshot.inputs) }
        return inputIndex!.at[id]
    }
}

extension SessionSnapshot {
    /// Applies a numbered event: compares the epoch first, then the seq. Every party that applies
    /// the same events to the same snapshot ends with the same state. A client applying event after
    /// event keeps a ``SnapshotDraft`` instead, which does not copy the timeline for each one.
    public func applying(_ envelope: EventEnvelope) -> ApplyResult {
        var draft = SnapshotDraft(self)
        return draft.apply(envelope)
    }

    /// Applies one event regardless of numbering. Updates of turns, items and interactions outside
    /// the loaded turns are ignored (history pages bring the latest versions), except interactions
    /// that still wait for an answer, which a snapshot always holds.
    public func reducing(_ event: Event) -> SessionSnapshot {
        var draft = SnapshotDraft(self)
        return draft.reduce(event) ? draft.snapshot : self
    }

    /// Adds an older history page in front of the loaded turns. Items and interactions already
    /// present keep whichever version has the higher `rev`.
    public func merging(_ page: HistoryResult) -> SessionSnapshot {
        var out = mergingArrays(turns: page.turns, items: page.items, interactions: page.interactions)
        out.hasMoreBefore = page.hasMoreBefore
        out.before = page.before
        if let folds = page.folds, !folds.isEmpty { out.folds = (self.folds ?? []) + folds }
        return out
    }

    /// Replaces a folded turn with the full turn from `session/turn`.
    public func expanding(_ result: TurnResult) -> SessionSnapshot {
        var out = mergingArrays(turns: [result.turn], items: result.items, interactions: result.interactions)
        let folds = (self.folds ?? []).filter { $0.turn != result.turn.id }
        out.folds = folds.isEmpty ? nil : folds
        return out
    }

    /// Adds turns, items and interactions not already present, keeping the higher `rev`, in one
    /// pass per list however long the timeline.
    private func mergingArrays(turns: [Turn], items: [Item], interactions: [Interaction]) -> SessionSnapshot {
        var out = self
        // Turns already loaded are kept as they are.
        out.turns = self.turns.merging(turns) { _, _ in false }
        out.items = self.items.merging(items) { $0.rev > $1.rev }
        if !interactions.isEmpty {
            var at: [String: Int] = [:]
            for (i, interaction) in out.interactions.enumerated() where at[interaction.id] == nil { at[interaction.id] = i }
            for interaction in interactions {
                if let i = at[interaction.id] {
                    if interaction.rev > out.interactions[i].rev { out.interactions[i] = interaction }
                } else {
                    at[interaction.id] = out.interactions.count
                    out.interactions.append(interaction)
                }
            }
        }
        return out
    }
}

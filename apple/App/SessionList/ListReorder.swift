import CoveKit
import SwiftUI

/// Reordering the session list by touch (components §1 “Order and pins”): a finger resting on a row for
/// `delay.lift` lifts the row with every visible row under it; the block follows the finger among its siblings, which
/// slide aside as whole blocks; lifting the finger drops it there. An immediate swipe scrolls and a tap opens, as
/// before; a touch the system cancels returns it. Slots follow `ListSlots` (the desktop's
/// `design/interaction/list-slots.js`).
///
/// Row gestures must use `LiftDragGesture` (a UIKit `UILongPressGestureRecognizer` via
/// `UIGestureRecognizerRepresentable`) rather than SwiftUI `.simultaneousGesture(LongPressGesture...)`,
/// which blocks `List` scrolling on iOS 26+.
@MainActor @Observable
final class ListReorder {
    struct Lift: Equatable {
        let place: NavigationPlace
        let from: Int
        /// Each sibling's rows, top to bottom; `spans[from]` is the lifted block.
        let spans: [[String]]
        let size: CGFloat
        /// Finger minus the block's top, taken at the finger's first report after the lift.
        var grab: CGFloat?
        var top: CGFloat
        var slot: Int
    }

    /// A row that moved: the order it makes, and where it is now among the siblings shown.
    struct Move {
        let layout: NavigationLayout
        let slot: Int
        let count: Int
    }

    /// The coordinate space rows report their frames in: the list's own.
    nonisolated static let space = "home-list"
    /// How close to the list's top or bottom edge the finger scrolls it: one touch target.
    static let edge = CoveTheme.Size.hit

    private(set) var lift: Lift?
    /// How far each sibling row slides to open the gap.
    private(set) var shifts: [String: CGFloat] = [:]
    /// Bumps on every lift, for its haptic.
    private(set) var lifts = 0
    /// Where the finger is in the list once it moves while lifted: near an edge the list scrolls.
    private(set) var finger: CGFloat?
    /// Row frames in ``space``, as rows lay out (before any slide).
    @ObservationIgnored var frames: [String: CGRect] = [:]

    var lifted: Set<String> { Set(lift.map { $0.spans[$0.from] } ?? []) }

    /// Lifts `row`'s block where it lies if it has siblings to move among (the finger may not have moved yet);
    /// false when it cannot move.
    func begin(_ row: NavigationRow, rows: [NavigationRow], nav: SessionNavigation, layout: NavigationLayout)
        -> Bool
    {
        guard lift == nil, let place = row.place(in: nav, layout: layout, rows: rows),
            let from = place.visible.firstIndex(of: place.id)
        else { return false }
        let spans = place.visible.map { id in
            NavigationRow.span(of: place, id: id, in: rows).map { rows[$0].map(\.id) } ?? []
        }
        guard let block = self.block(spans[from]) else { return false }
        lift = Lift(place: place, from: from, spans: spans, size: block.size, top: block.top, slot: from)
        finger = nil
        lifts += 1
        return true
    }

    /// The finger moved to `y`: the block follows it within its siblings and the slot under it opens.
    func move(to y: CGFloat, reduced: Bool) {
        guard var current = lift else { return }
        finger = y
        let grab = current.grab ?? y - current.top
        current.grab = grab
        // A sibling scrolled out of the list can't be passed until it scrolls back in.
        let blocks = current.spans.enumerated().map { index, ids in
            self.block(ids) ?? ListSlots.Block(top: index < current.from ? -.infinity : .infinity, size: 0)
        }
        let home = blocks[current.from]
        let reachable = blocks.filter { $0.top.isFinite }
        let low = reachable.map(\.top).min() ?? home.top
        let high = (reachable.map { $0.top + $0.size }.max() ?? home.top + home.size) - home.size
        current.top = min(max(y - grab, low), high)
        let slot = ListSlots.slot(blocks, from: current.from, top: current.top, pointer: y)
        lift = current
        guard slot != current.slot else { return }
        lift?.slot = slot
        var next: [String: CGFloat] = [:]
        let range = slot > current.from ? (current.from + 1)...slot : slot...max(slot, current.from - 1)
        if slot != current.from {
            for index in range {
                for id in current.spans[index] { next[id] = slot > current.from ? -current.size : current.size }
            }
        }
        // motion: Reordering the session list (iPhone, iPad)
        withAnimation(reduced ? nil : .easeOut(duration: CoveTheme.Motion.fast)) { shifts = next }
    }

    /// The finger lifted (`commit`) or the touch was cancelled: the move, or nil when nothing moves.
    func end(commit: Bool, layout: NavigationLayout, reduced: Bool) -> Move? {
        guard let current = lift else { return nil }
        let moved = commit ? layout.moving(current.place, to: current.slot) : nil
        // motion: Reordering the session list (iPhone, iPad)
        withAnimation(reduced ? nil : .easeOut(duration: CoveTheme.Motion.fast)) {
            lift = nil
            shifts = [:]
            finger = nil
        }
        return moved.map { Move(layout: $0, slot: current.slot, count: current.spans.count) }
    }

    /// A row's VoiceOver Move Up / Move Down: one slot, said aloud.
    static func step(
        _ row: NavigationRow, by delta: Int, in rows: [NavigationRow], nav: SessionNavigation, layout: NavigationLayout
    ) -> Move? {
        guard let place = row.place(in: nav, layout: layout, rows: rows),
            let from = place.visible.firstIndex(of: place.id)
        else { return nil }
        return layout.moving(place, to: from + delta).map {
            Move(layout: $0, slot: from + delta, count: place.visible.count)
        }
    }

    private func block(_ ids: [String]) -> ListSlots.Block? {
        guard let first = ids.first.flatMap({ frames[$0] }), let last = ids.last.flatMap({ frames[$0] }) else {
            return nil
        }
        return ListSlots.Block(top: first.minY, size: last.maxY - first.minY)
    }
}

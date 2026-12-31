import CoveKit
import SwiftUI
import UIKit

@Observable @MainActor
final class TimelineListScroll {
    struct Target: Equatable {
        let rowID: String
        var lineID: String?
        let gap: CGFloat

        static let end = Target(rowID: TimelineListScroll.endID, gap: 0)
    }

    nonisolated static let endID = "timeline-end"
    @ObservationIgnored private(set) var target: Target?
    private(set) var waitingForHistory = false
    /// The first placement of a pushed page is still settling: the rows are measured as they reach the screen,
    /// and each measurement can move the end. The list stays out of sight for those frames so the push never
    /// shows its top or middle first.
    private(set) var landing = false
    @ObservationIgnored private var landings = 0
    @ObservationIgnored private var placedTop: CGFloat?
    @ObservationIgnored private var pendingRead: (TimelineViewport, SessionDetailModel, TimelineRows)?
    @ObservationIgnored private var proxy: ScrollViewProxy?
    @ObservationIgnored private var reading: Target?
    private(set) var showsJump = false
    private(set) var hasNewOutput = false
    private(set) var extraHeight: CGFloat = 0
    @ObservationIgnored private weak var list: UIScrollView?
    private let lines = NSHashTable<TimelineListLine.Line>.weakObjects()
    @ObservationIgnored private(set) var follows = true
    @ObservationIgnored private var opened = false
    @ObservationIgnored private var interacting = false
    @ObservationIgnored private var paging = false
    @ObservationIgnored private var foldTop: CGFloat = 0
    @ObservationIgnored private var scheduled = false
    /// When the reader came to this page, or back to the app, until they scroll or send. A turn that had ended by
    /// then ended out of sight, even if it only arrives now.
    @ObservationIgnored private var arrivedAt: String?
    @ObservationIgnored private var leftAtEnd = false
    @ObservationIgnored private var placed: ((UIScrollView) -> Void)?

    func detach() {
        proxy = nil
        pendingRead = nil
        interacting = false
    }

    func attach(_ list: UIScrollView, line: TimelineListLine.Line) {
        self.list = list
        lines.add(line)
        if target != nil { schedule() }
    }

    /// A snapshot is usable before the follow-up requests finish. Only a saved row outside
    /// the current tail needs to wait for history, which can arrive a page at a time.
    func open(_ model: SessionDetailModel, rows: TimelineRows, proxy: ScrollViewProxy) {
        self.proxy = proxy
        guard !opened, !rows.isEmpty, model.notificationReceipt == nil else { return }
        arrivedAt = model.nowISO
        if goToAnswer(model, rows: rows) { return }
        if let saved = model.readingPosition, !saved.followsBottom {
            if rows.contains(where: { $0.id == saved.rowID }) {
                go(to: Target(rowID: saved.rowID, gap: saved.offset))
                return
            }
            if model.isSubscribing {
                waitingForHistory = true
                return
            }
        }
        // The first bubble is already on screen while creating this session. There is no history to hide.
        if !model.turns.isEmpty || rows.count > 1 { land() }
        // Placed in points once the list is there: List can land a jump by ID on an estimate
        // and finish it frames later, after the push has shown it.
        targetEnd(model)
        schedule()
    }

    /// A final answer that was not on this screen yet is read from its start, not from its end.
    private func goToAnswer(_ model: SessionDetailModel, rows: TimelineRows) -> Bool {
        guard let turn = model.turns.last, turn.id != model.shownAnswer, let answer = turn.finalAnswerID,
            rows.lastRowID == turn.scrollID
        else { return false }
        hasNewOutput = false
        model.shownAnswer = turn.id
        model.readingPosition = nil
        go(to: Target(rowID: turn.scrollID, lineID: answer, gap: CoveTheme.Space.s2))
        // A short one ends up at the end and follows it; otherwise this is the place to come back to.
        placed = { [weak self] list in
            self?.remember(in: list, viewport: TimelineViewport(list), model: model, rows: rows)
        }
        return true
    }

    /// The last turn changed, or the app came back.
    func showAnswer(of model: SessionDetailModel, rows: TimelineRows, active: Bool) {
        guard opened, active, let turn = model.turns.last, turn.id != model.shownAnswer, turn.finalAnswerID != nil
        else { return }
        if let arrivedAt, turn.hasEnded(by: arrivedAt), goToAnswer(model, rows: rows) { return }
        model.shownAnswer = turn.id
    }

    /// The app goes to the background. Someone reading further up keeps that place.
    func leave() {
        leftAtEnd = opened && follows
        arrivedAt = nil
    }

    func comeBack(to model: SessionDetailModel) {
        if leftAtEnd { arrivedAt = model.nowISO }
        leftAtEnd = false
    }

    /// The reader has taken over, or was brought to something else.
    func watchFromNowOn() {
        arrivedAt = nil
    }

    private func land() {
        landing = true
        landings += 1
        let current = landings
        // A placement that never settles still shows the conversation.
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.landingLimit) { [weak self] in
            guard let self, landings == current else { return }
            landing = false
        }
    }

    func go(to target: Target) {
        // A pushed page shows a saved line or a notification's receipt only once it is there.
        if !opened { land() }
        opened = true
        follows = false
        placed = nil
        foldTop = 0
        extraHeight = 0
        self.target = target
        reading = target
        proxy?.scrollTo(target.rowID, anchor: .topLeading)
        schedule()
    }

    func rowsChanged(from oldFirst: String?, rows: TimelineRows, model: SessionDetailModel, proxy: ScrollViewProxy) {
        if rows.isEmpty {
            if opened { model.readingPosition = nil }
            opened = false
            waitingForHistory = false
            interacting = false
            resetToEnd()
            return
        }
        guard opened else {
            open(model, rows: rows, proxy: proxy)
            return
        }
        guard let reading else { return }
        guard rows.contains(where: { $0.id == reading.rowID }) else {
            followEnd(model)
            return
        }
        guard let oldFirst, oldFirst != rows.first?.id, rows.contains(where: { $0.id == oldFirst }) else { return }
        // A cell for this ID can still be on screen at its old index during the insertion.
        target = reading
        DispatchQueue.main.async { [weak self] in
            guard let self, self.reading == reading else { return }
            self.proxy?.scrollTo(reading.rowID, anchor: .topLeading)
            schedule()
        }
    }

    private func resetToEnd() {
        pendingRead = nil
        placedTop = nil
        follows = true
        target = nil
        reading = nil
        foldTop = 0
        extraHeight = 0
        showsJump = false
        hasNewOutput = false
    }

    private func targetEnd(_ model: SessionDetailModel) {
        placed = nil
        opened = true
        resetToEnd()
        model.readingPosition = nil
        target = .end
    }

    func followEnd(_ model: SessionDetailModel) {
        watchFromNowOn()
        targetEnd(model)
        proxy?.scrollTo(Self.endID, anchor: .bottom)
        schedule()
    }

    /// List can move the offset by the height added to a tall last turn. Capture the reading
    /// line before expanding, even at the end. A collapse may also need space below that line.
    func prepareToggle(closing: Bool) {
        pendingRead = nil
        follows = false
        target = nil
        reading = nil
        if extraHeight == 0 { foldTop = 0 }
        guard let list else { return }
        let top = TimelineViewport(list).top
        if closing {
            foldTop = max(0, top)
        } else {
            reading = firstVisible(in: list, at: top)
        }
    }

    func outputChanged() {
        if !follows { hasNewOutput = true }
    }

    func moved(from old: TimelineViewport, to now: TimelineViewport, model: SessionDetailModel, rows: TimelineRows) {
        guard opened, now.height > 0 else { return }
        let resized = old.maxTop != now.maxTop || old.height != now.height
        let away = now.top < now.maxTop - CoveTheme.Space.s2
        defer {
            showsJump = away && !follows
            if !away { hasNewOutput = false }
        }
        if target != nil {
            schedule()
            return
        }
        if let placedTop {
            self.placedTop = nil
            // Placing a saved line or restoring the top after a fold is not a new reading choice.
            if !resized && !now.outOfBounds && abs(now.top - placedTop) <= 1 { return }
        }
        if interacting {
            if model.hasMoreBefore || paging {
                // The loading bars change the first cell's height under an active drag. Keep the
                // last line the finger chose until the list has applied the new header height.
                if resized, abs(now.top - old.top) < 1, let reading {
                    target = reading
                    schedule()
                    return
                }
                if let list { reading = firstVisible(in: list, at: now.top) }
            }
            if foldTop > 0 {
                foldTop = min(foldTop, max(0, now.top))
                resizeFloor(now)
            }
            if !paging, now.top < old.top, now.top <= now.height, model.hasMoreBefore,
                !model.isLoadingHistory, !model.historyFailed
            {
                paging = true
                Task { await model.loadOlderHistory() }
            }
            return
        }

        // A status-bar tap or VoiceOver scroll moves the offset without a drag. A reload can
        // briefly report top zero with a different extent while still showing the last cells.
        if !resized, !now.outOfBounds, now.top != old.top {
            let wasAway = old.top < old.maxTop - CoveTheme.Space.s2
            if (away && (!follows || !wasAway)) || (!away && !follows && wasAway && foldTop == 0) {
                pendingRead = (now, model, rows)
                schedule()
            }
            return
        }
        if !resized, now.outOfBounds {
            if now.top > now.maxTop + 1, foldTop == 0 {
                // Resolve this after layout. Scrolling to the end from inside a geometry update
                // would start another placement against the previous set of visible cells.
                targetEnd(model)
            } else if now.top < -1 {
                reading = nil
                foldTop = 0
                extraHeight = 0
            }
        }
        if resized || now.outOfBounds { schedule() }
    }

    func phaseChanged(to phase: ScrollPhase, model: SessionDetailModel, rows: TimelineRows) {
        if phase == .interacting {
            landing = false
            opened = true
            watchFromNowOn()
            placed = nil
            interacting = true
            paging = false
            follows = false
            target = nil
            if let list { reading = firstVisible(in: list, at: TimelineViewport(list).top) }
        } else if phase == .idle, interacting, let list {
            interacting = false
            guard target == nil else { return }
            remember(in: list, viewport: TimelineViewport(list), model: model, rows: rows)
            schedule()
        }
    }

    private func remember(
        in list: UIScrollView, viewport: TimelineViewport, model: SessionDetailModel, rows: TimelineRows
    ) {
        if extraHeight == 0 { foldTop = 0 }
        if viewport.top >= viewport.maxTop - CoveTheme.Space.s2 {
            resetToEnd()
            model.readingPosition = nil
        } else {
            follows = false
            reading = firstVisible(in: list, at: viewport.top)
            if let reading {
                model.readingPosition = SessionReadingPosition(
                    rowID: reading.rowID, offset: reading.gap, followsBottom: false,
                    turnPosition: rows.anchorTurnPosition(forRowID: reading.rowID))
            }
        }
    }

    private func firstVisible(in list: UIScrollView, at top: CGFloat) -> Target? {
        guard let (id, frame) = frames(in: list).filter({ $0.1.maxY > top }).min(by: { $0.1.minY < $1.1.minY })
        else { return nil }
        return Target(rowID: id, gap: frame.minY - top)
    }

    private func frames(in list: UIScrollView, lineID: String? = nil) -> [(String, CGRect)] {
        let cells = (list as? UICollectionView)?.visibleCells
        return lines.allObjects.compactMap { line in
            guard !line.inRow || line.id == lineID, line.window != nil else { return nil }
            let cell = cells?.first(where: { line.isDescendant(of: $0) })
            guard cell != nil || (cells == nil && line.isDescendant(of: list)) else { return nil }
            var frame = line.convert(line.bounds, to: list)
            // A row's line is its cell's top. While a row resizes under an animation, its content is
            // drawn off by part of the change; the cell is where the row really is.
            if !line.inRow, let cell { frame.origin.y = cell.frame.minY }
            return (line.id, frame)
        }
    }

    private func resizeFloor(_ viewport: TimelineViewport) {
        let needed = viewport.spaceAfterFold(holding: foldTop, reserved: extraHeight)
        if needed <= 1 {
            foldTop = 0
            extraHeight = 0
        } else if abs(needed - extraHeight) > 1 {
            extraHeight = needed
        }
    }

    /// Coalesce changes during the list's layout pass. Read the current insets and rows after self-sizing.
    private func schedule() {
        guard !scheduled else { return }
        scheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            scheduled = false
            align()
        }
    }

    private func align() {
        let read = pendingRead
        pendingRead = nil
        guard opened, let list, list.window?.isHidden == false,
            target != nil || (!interacting && !list.isDragging && !list.isDecelerating)
        else { return }

        // The offset arrives before the cells at that offset. Read after layout, even if the
        // system is still scrolling, and never interrupt the animation to take a reading.
        if let (observed, model, rows) = read, target == nil {
            list.layoutIfNeeded()
            let viewport = TimelineViewport(list)
            // The list sometimes publishes the offset and its new extent in separate callbacks.
            // Only leave the end if the offset really moved independently of the layout.
            let sameExtent = abs(viewport.maxTop - observed.maxTop) <= 1 && viewport.height == observed.height
            if !follows || sameExtent || list.isScrollAnimating {
                if foldTop > 0 {
                    foldTop = min(foldTop, max(0, viewport.top))
                    resizeFloor(viewport)
                }
                remember(in: list, viewport: viewport, model: model, rows: rows)
                showsJump = !follows
                return
            }
        }
        // The destination cells can already be on screen while List is still animating to
        // an old estimate. Stop that correction before layout replaces the destination cells.
        // Leave a reader's own scroll alone.
        if list.isScrollAnimating {
            if target != nil || foldTop > 0 {
                list.stopScrollingAndZooming()
            } else if !follows {
                return
            }
        }
        list.layoutIfNeeded()
        let viewport = TimelineViewport(list)
        guard viewport.height > 0, viewport.contentHeight > 0 else { return }
        let top: CGFloat
        if let reading, !follows {
            let frames = frames(in: list, lineID: reading.lineID)
            guard let (_, row) = frames.first(where: { $0.0 == reading.rowID }) else {
                proxy?.scrollTo(reading.rowID, anchor: .topLeading)
                return
            }
            // A refreshed snapshot can remove a receipt before its turn reaches the screen.
            // Once the row has laid out, its own top is the fallback for a missing line.
            if let lineID = reading.lineID {
                let line = frames.first(where: { $0.0 == lineID })?.1 ?? row
                top = viewport.clamp(line.minY - reading.gap)
                self.reading = Target(rowID: reading.rowID, gap: row.minY - top)
            } else {
                top = viewport.clamp(row.minY - reading.gap)
            }
        } else if foldTop > 0 {
            top = viewport.clamp(foldTop)
        } else {
            top = follows ? viewport.maxTop : viewport.clamp(viewport.top)
        }
        // Reopening can use up the spacer even while a reading line is holding the position.
        if foldTop > 0 { resizeFloor(viewport) }
        // Start a long jump by ID. If the first jump landed on an estimate, List can ignore
        // another request for the same ID. Correct the remaining distance in points below.
        if follows && target != .end && top > 0 && abs(viewport.top - top) > viewport.height {
            target = .end
            proxy?.scrollTo(Self.endID, anchor: .bottom)
            return
        }
        if abs(viewport.top - top) > 0.5 || abs(viewport.leading) > 0.5 {
            let insets = list.adjustedContentInset
            placedTop = top
            list.setContentOffset(CGPoint(x: -insets.left, y: top - insets.top), animated: false)
            if target == .end {
                // Placing the last cells replaces their estimates with measured heights, which moves the
                // end again. Settle it in this pass, so the next frame already shows the end.
                var placed = TimelineViewport(list)
                for _ in 0..<Self.settlePasses {
                    list.layoutIfNeeded()
                    // List can start its own animated correction toward an old estimate meanwhile.
                    if list.isScrollAnimating {
                        list.stopScrollingAndZooming()
                        list.layoutIfNeeded()
                    }
                    placed = TimelineViewport(list)
                    guard abs(placed.top - placed.maxTop) > 1 else { break }
                    placedTop = placed.maxTop
                    list.setContentOffset(CGPoint(x: -insets.left, y: placed.maxTop - insets.top), animated: false)
                }
                if abs(placed.top - placed.maxTop) > 1 || list.isScrollAnimating {
                    if placed.maxTop != viewport.maxTop { schedule() }
                    return
                }
            }
        }
        target = nil
        waitingForHistory = false
        landing = false
        if let placed {
            self.placed = nil
            list.layoutIfNeeded()
            placed(list)
        }
    }

    /// Enough for a screen of rows measured against their estimates, a few at a time.
    private static let settlePasses = 8
    /// Seconds a pushed page may keep its conversation out of sight while the first placement settles.
    private static let landingLimit = 0.5
}

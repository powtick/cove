import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Hosted scroll geometry checks for `ChatTimelineView` (`design/components.md` §6).
@MainActor
final class ChatTimelineScrollTests: ChatTimelineTestCase {
    func testOffsetPastEndRecoversToShowLastRowWithoutDrag() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        // Wait for the loading-bars scroll view to lay out before history arrives.
        waitUntil("initial loading layout") {
            window.layoutIfNeeded()
            return self.timelineScrollView(in: window) != nil
        }

        let turns = (0..<18).map { index in
            makeTurn(
                index,
                replyParagraphs: index.isMultiple(of: 2) ? 18 : 1,
                replyPrefix: "Reply \(index)"
            )
        }
        model.turns = turns
        model.isSubscribing = false

        // Wait until the list has laid out the last turn.
        waitUntil("history laid out at bottom", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window),
                scrollView.contentSize.height > scrollView.bounds.height
            else { return false }
            let (_, bottom, _) = self.visibleRange(of: scrollView)
            return bottom >= scrollView.contentSize.height - CoveTheme.Space.s2
                && bottom <= scrollView.contentSize.height + CoveTheme.Space.s1
        }

        // Flush pending main-actor tasks so the list has settled before perturbing the offset.
        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window), "Missing timeline UIScrollView")
        let initialContentHeight = scrollView.contentSize.height
        XCTAssertGreaterThan(initialContentHeight, scrollView.bounds.height)

        // Force the underlying UIScrollView completely past its content, simulating an estimate shrink.
        let pastEndY = initialContentHeight + 200
        scrollView.setContentOffset(CGPoint(x: 0, y: pastEndY), animated: false)
        let (perturbedTop, _, _) = visibleRange(of: scrollView)
        XCTAssertGreaterThanOrEqual(
            perturbedTop, initialContentHeight,
            "Expected test perturbation to place visible range past content"
        )
        window.layoutIfNeeded()

        // Without any user drag, the timeline must self-heal back onto the bottom showing the last row.
        waitUntil("scroll view recovers from blank past-end offset", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            let (top, bottom, _) = self.visibleRange(of: current)
            return top < current.contentSize.height - CoveTheme.Space.s2
                && bottom >= current.contentSize.height - CoveTheme.Space.s2
                && bottom <= current.contentSize.height + CoveTheme.Space.s1
        }

        let recovered = try XCTUnwrap(timelineScrollView(in: window))
        let (visibleTop, visibleBottom, viewportHeight) = visibleRange(of: recovered)
        XCTAssertGreaterThan(viewportHeight, 0)
        XCTAssertLessThan(visibleTop, recovered.contentSize.height)
        XCTAssertGreaterThanOrEqual(visibleBottom, recovered.contentSize.height - CoveTheme.Space.s2)
        XCTAssertLessThanOrEqual(visibleBottom, recovered.contentSize.height + CoveTheme.Space.s1)

        // Confirm the visible viewport actually renders the last row's content (not a blank background).
        let visibleViewportInWindow = visibleViewportFrame(of: recovered, in: window)
        XCTAssertTrue(
            viewportHasRenderedContent(in: window, rect: visibleViewportInWindow),
            "Expected non-blank rendered pixels in \(visibleViewportInWindow) after recovery"
        )
    }

    func testShortConversationStaysTopAligned() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        model.turns = [makeTurn(0, replyParagraphs: 1, replyPrefix: "Short reply")]
        model.isSubscribing = false

        waitUntil("short conversation laid out", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window) else { return false }
            return scrollView.contentSize.height > 20
                && scrollView.contentSize.height < self.visibleRange(of: scrollView).viewport
        }

        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        let (visibleTop, _, viewportHeight) = visibleRange(of: scrollView)
        XCTAssertLessThan(scrollView.contentSize.height, viewportHeight)
        XCTAssertLessThanOrEqual(abs(visibleTop), 2, "Short conversation should remain top-aligned, got \(visibleTop)")
    }

    /// The owner's screenshot (iOS 26, 0.1.9): a short conversation opened with its column 16 pt to the left and its
    /// top under the title bar, every row still on screen, and stayed there until dragged.
    func testShortConversationKnockedSidewaysAndUnderTheBarComesBack() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        model.turns = [makeTurn(0, replyParagraphs: 1, replyPrefix: "Short reply")]
        model.isSubscribing = false

        waitUntil("short conversation laid out", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window) else { return false }
            return scrollView.contentSize.height > 20
                && scrollView.contentSize.height < self.visibleRange(of: scrollView).viewport
        }
        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        XCTAssertLessThanOrEqual(scrollView.contentSize.width, scrollView.bounds.width + 1)
        scrollView.setContentOffset(CGPoint(x: CoveTheme.Space.s2, y: 0), animated: false)
        XCTAssertGreaterThan(visibleRange(of: scrollView).top, CoveTheme.Space.s2)
        window.layoutIfNeeded()

        waitUntil("short conversation back at its top and leading edge", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            return abs(self.visibleRange(of: current).top) <= 2
                && abs(current.contentOffset.x + current.adjustedContentInset.left) <= 2
        }
        let recovered = try XCTUnwrap(timelineScrollView(in: window))
        XCTAssertLessThanOrEqual(abs(visibleRange(of: recovered).top), 2)
        XCTAssertLessThanOrEqual(abs(recovered.contentOffset.x + recovered.adjustedContentInset.left), 2)
    }

    func testSavedReadingPositionIsNotPulledToBottomAndStillClampsIfOffContent() throws {
        let model = try makeDetailModel()
        model.readingPosition = SessionReadingPosition(
            rowID: "turn-turn2", offset: 12, followsBottom: false, turnPosition: 2
        )
        model.shownAnswer = "turn29"
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        let turns = (0..<30).map { index in
            makeTurn(index, replyParagraphs: index.isMultiple(of: 2) ? 14 : 2, replyPrefix: "Reply \(index)")
        }
        model.turns = turns
        model.isSubscribing = false

        waitUntil("saved reading position restored above bottom", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window),
                scrollView.contentSize.height > scrollView.bounds.height * 2
            else { return false }
            let (top, bottom, _) = self.visibleRange(of: scrollView)
            return top >= 0 && bottom < scrollView.contentSize.height - 500
        }

        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        let (_, restoredBottom, _) = visibleRange(of: scrollView)
        XCTAssertLessThan(
            restoredBottom, scrollView.contentSize.height - 500,
            "Initial landing must not override a restored reading position"
        )

        // Even with followsLatest == false, forcing the offset completely past content must clamp back onto content.
        let pastEndY = scrollView.contentSize.height + 200
        scrollView.setContentOffset(CGPoint(x: 0, y: pastEndY), animated: false)
        window.layoutIfNeeded()

        waitUntil("non-following past-end offset clamps back into content", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            let (top, bottom, _) = self.visibleRange(of: current)
            return top < current.contentSize.height - CoveTheme.Space.s2
                && bottom <= current.contentSize.height + CoveTheme.Space.s1
        }

        let clamped = try XCTUnwrap(timelineScrollView(in: window))
        let clampedViewportInWindow = visibleViewportFrame(of: clamped, in: window)
        XCTAssertTrue(
            viewportHasRenderedContent(in: window, rect: clampedViewportInWindow),
            "Expected non-blank rendered pixels after clamping into content"
        )
    }

    func testLoadingBarsAndEarlierPageKeepTheLineDuringADrag() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        model.hasMoreBefore = true
        model.turns = (20..<40).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply") }
        model.readingPosition = SessionReadingPosition(rowID: "turn-turn20", offset: -45, followsBottom: false)
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        func gap(_ index: Int) -> CGFloat? {
            list.cellForItem(at: IndexPath(item: index, section: 0)).map {
                $0.frame.minY - self.visibleRange(of: list).top
            }
        }
        waitUntil("first loaded turn at the reading line") { abs((gap(1) ?? 0) + 45) < 1 }
        scroll.phaseChanged(to: .interacting, model: model, rows: TimelineRows(turns: model.turns, messages: []))
        list.contentOffset.y += 15
        flushMainQueue(in: window)
        let before = try XCTUnwrap(gap(1))
        let header = IndexPath(item: 0, section: 0)
        let height = try XCTUnwrap(list.cellForItem(at: header)).frame.height
        model.isLoadingHistory = true
        waitUntil("loading bars in the header") { (list.cellForItem(at: header)?.frame.height ?? 0) > height }
        flushMainQueue(in: window)
        XCTAssertEqual(try XCTUnwrap(gap(1)), before, accuracy: 1)
        model.turns.insert(contentsOf: (0..<20).map { makeTurn($0, replyParagraphs: 3, replyPrefix: "Earlier") }, at: 0)
        model.isLoadingHistory = false
        waitUntil("same line after insert") { abs((gap(21) ?? 0) - before) < 1 }
        scroll.phaseChanged(to: .idle, model: model, rows: TimelineRows(turns: model.turns, messages: []))
        flushMainQueue(in: window)
        XCTAssertEqual(try XCTUnwrap(gap(21)), before, accuracy: 1)
    }

    func testReadingLineStaysPutAcrossPagingOutputAndKeyboard() throws {
        let model = try makeDetailModel()
        let bottom = BottomExtra()
        let saved = SessionReadingPosition(rowID: "turn-turn29", offset: -105, followsBottom: false, turnPosition: 29)
        model.readingPosition = saved
        model.turns = (20..<60).map { makeTurn($0, replyParagraphs: $0 % 5, replyPrefix: "Reply \($0)") }
        let window = try hostTimeline(model: model, bottomExtra: bottom)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        func checkLine(_ label: String, _ row: Int) {
            waitUntil(label) {
                window.layoutIfNeeded()
                let indexPath = IndexPath(item: row + 1, section: 0)
                guard let cell = list.cellForItem(at: indexPath) else { return false }
                return abs(cell.frame.minY - self.visibleRange(of: list).top - saved.offset) <= 1
            }
        }
        checkLine("saved line restored", 9)
        model.turns.insert(contentsOf: (0..<20).map { makeTurn($0, replyParagraphs: 6, replyPrefix: "Earlier") }, at: 0)
        checkLine("same line after paging", 29)
        model.turns.append(makeTurn(60, replyParagraphs: 10, replyPrefix: "New reply"))
        bottom.height = 300
        flushMainQueue(in: window)
        checkLine("same line above keyboard after new output", 29)
    }

    func testFollowsGrowingReplyAndNewTurns() throws {
        let model = try makeDetailModel()
        model.turns = (0..<300).map { makeTurn($0, replyParagraphs: 1, replyPrefix: "Reply \($0)") }
        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        func checkEnd(_ label: String) {
            waitUntil(label) {
                window.layoutIfNeeded()
                let last = IndexPath(item: model.turns.count, section: 0)
                return list.indexPathsForVisibleItems.contains(last)
                    && abs(self.visibleRange(of: list).bottom - list.contentSize.height) <= 1
            }
        }
        checkEnd("last of 300 turns")
        let lastReply = IndexPath(item: 300, section: 0)
        let height = try XCTUnwrap(list.cellForItem(at: lastReply)).frame.height
        model.turns[299] = makeTurn(299, replyParagraphs: 20, replyPrefix: "Longer reply")
        waitUntil("reply grew") {
            guard let cell = list.cellForItem(at: lastReply) else { return false }
            return cell.frame.height > height + 400
        }
        checkEnd("end of growing reply")
        model.turns.append(makeTurn(300, replyParagraphs: 1, replyPrefix: "New reply"))
        checkEnd("end of new turn")
    }
}

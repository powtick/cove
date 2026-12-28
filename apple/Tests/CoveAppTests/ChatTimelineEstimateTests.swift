import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Tall, uneven turns in a self-sizing list. A saved line holds still, and the list draws its visible
/// rows on opening, after inset changes and after a jump past either edge (design/components.md §6).
@MainActor
final class ChatTimelineEstimateTests: ChatTimelineTestCase {
    func testTailOpensDrawnBeforeSubscriptionFinishes() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true
        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }
        model.turns = (0..<20).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)") }
        waitUntil("snapshot visible at the end while follow-up calls are pending") {
            window.layoutIfNeeded()
            guard let list = self.timelineScrollView(in: window) as? UICollectionView,
                list.indexPathsForVisibleItems.contains(IndexPath(item: 20, section: 0))
            else { return false }
            return self.isAtTheEndWithRowsDrawn(in: window)
        }
        XCTAssertTrue(model.isSubscribing)
        model.isSubscribing = false
        flushMainQueue(in: window)
        XCTAssertTrue(isAtTheEndWithRowsDrawn(in: window))
    }

    func testOpensAtASavedRowAsSoonAsItArrives() throws {
        for needsHistory in [false, true] {
            let model = try makeDetailModel()
            let scroll = TimelineListScroll()
            model.isSubscribing = true
            model.readingPosition = SessionReadingPosition(
                rowID: "turn-turn5", offset: -90, followsBottom: false, turnPosition: 5)
            model.shownAnswer = "turn39"
            let window = try hostTimeline(model: model, scroll: scroll)
            defer { window.isHidden = true }
            let turns = (0..<40).map { makeTurn($0, replyParagraphs: 3, replyPrefix: "Reply") }
            let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
            if needsHistory {
                model.turns = Array(turns.suffix(20))
                waitUntil("loading earlier history without showing the tail") { scroll.waitingForHistory }
            }
            model.turns = turns
            waitUntil("saved row placed before follow-up calls finish") {
                guard !scroll.waitingForHistory, let cell = list.cellForItem(at: IndexPath(item: 6, section: 0))
                else { return false }
                return abs(cell.frame.minY - self.visibleRange(of: list).top + 90) <= 1
            }
            model.isSubscribing = false
            flushMainQueue(in: window)
            let cell = try XCTUnwrap(list.cellForItem(at: IndexPath(item: 6, section: 0)))
            XCTAssertEqual(cell.frame.minY - visibleRange(of: list).top, -90, accuracy: 1)
        }
    }

    func testASavedReadingPositionComesBackAndHoldsStill() throws {
        for (count, row, offset) in [(30, 2, 12.0), (60, 9, -240.0), (40, 14, 40.0)] {
            let label = "turn \(row) of \(count)"
            let window = try openLongConversation(count: count, savedRow: row, offset: offset)
            defer { window.isHidden = true }

            assertHoldsStill(in: window, label)
            let scrollView = try XCTUnwrap(timelineScrollView(in: window))
            let (top, bottom, _) = visibleRange(of: scrollView)
            let list = try XCTUnwrap(scrollView as? UICollectionView)
            let cell = try XCTUnwrap(list.cellForItem(at: IndexPath(item: row + 1, section: 0)))
            XCTAssertEqual(cell.frame.minY - top, offset, accuracy: 1, "\(label) lost the saved line")
            XCTAssertGreaterThan(top, CoveTheme.Size.hit * 4, "\(label) stayed at the top")
            XCTAssertLessThan(bottom, scrollView.contentSize.height - 500, "\(label) was pulled to the end")
            XCTAssertTrue(
                viewportHasRenderedContent(in: window, rect: visibleViewportFrame(of: scrollView, in: window)),
                "\(label) shows nothing"
            )
        }
    }

    /// Back at the end, the view follows it, so the end it rests on is the real one once the rows there are laid out.
    func testKnockedPastTheEndWhileReadingItComesBackToTheEndWithRowsDrawn() throws {
        let window = try openLongConversation(count: 40, savedRow: 6, offset: 12)
        defer { window.isHidden = true }
        assertHoldsStill(in: window, "restored")

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        scrollView.setContentOffset(CGPoint(x: 0, y: scrollView.contentSize.height + 400), animated: false)
        waitUntil("back at the end with its rows drawn", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            let (top, bottom, _) = self.visibleRange(of: current)
            return top < current.contentSize.height && bottom >= current.contentSize.height - CoveTheme.Space.s2
                && bottom <= current.contentSize.height + CoveTheme.Space.s1
                && self.viewportHasRenderedContent(in: window, rect: self.visibleViewportFrame(of: current, in: window))
        }
        assertHoldsStill(in: window, "back at the end")
        let settled = try XCTUnwrap(timelineScrollView(in: window))
        XCTAssertGreaterThanOrEqual(
            visibleRange(of: settled).bottom, settled.contentSize.height - CoveTheme.Space.s2, "left the end")
    }

    /// A last reply of dozens of Markdown blocks in the lazy stack set the estimates for every turn: the view opened at
    /// an estimated end with nothing drawn, or went blank as the bottom area grew for the keyboard, on a small phone
    /// even in a long conversation of ordinary replies.
    func testALongLastReplyOpensDrawnAtItsEndAndStaysSoAsTheBottomAreaGrows() throws {
        for (count, blocks) in [(8, 60), (12, 80), (60, 16)] {
            let label = "\(blocks) blocks after \(count - 1) turns"
            let model = try makeDetailModel()
            let bottom = BottomExtra()
            model.shownAnswer = "turn\(count - 1)"
            model.isSubscribing = true
            let window = try hostTimeline(model: model, bottomExtra: bottom)
            defer { window.isHidden = true }
            model.turns = (0..<count).map { index in
                markdownTurn(index, blocks: index == count - 1 ? blocks : index.isMultiple(of: 2) ? 16 : 4)
            }
            model.isSubscribing = false
            var lastHeight: CGFloat?
            waitUntil("\(label): at the end with its rows drawn", timeout: 10) {
                window.layoutIfNeeded()
                guard let list = self.timelineScrollView(in: window) else { return false }
                let height = list.contentSize.height
                defer { lastHeight = height }
                return height == lastHeight && self.isAtTheEndWithRowsDrawn(in: window)
            }
            assertHoldsStill(in: window, label)
            let list = try XCTUnwrap(timelineScrollView(in: window))
            XCTAssertTrue(
                isAtTheEndWithRowsDrawn(in: window),
                "\(label) left the end on opening, \(TimelineViewport(list)), reading \(String(describing: model.readingPosition))"
            )

            let originalHeight = visibleRange(of: list).viewport
            withAnimation(.smooth(duration: 0.35)) { bottom.height = 314 }  // design-lint: allow H6 mock keyboard
            waitUntil("\(label): at the end with its rows drawn above the keyboard") {
                window.layoutIfNeeded()
                return abs(self.visibleRange(of: list).viewport - (originalHeight - bottom.height)) <= 1
                    && self.isAtTheEndWithRowsDrawn(in: window)
            }
            assertHoldsStill(in: window, "\(label) above the keyboard")
            XCTAssertTrue(
                isAtTheEndWithRowsDrawn(in: window),
                "\(label) left the end above the keyboard, \(TimelineViewport(list))")
        }
    }

    func testKnockedAboveTheTopWhileReadingItComesBackToTheTopWithRowsDrawn() throws {
        let window = try openLongConversation(count: 40, savedRow: 6, offset: 12)
        defer { window.isHidden = true }
        assertHoldsStill(in: window, "restored")

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        scrollView.setContentOffset(CGPoint(x: 0, y: -scrollView.bounds.height * 4), animated: false)
        waitUntil("back at the top with its rows drawn", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            return abs(self.visibleRange(of: current).top) <= 2
                && self.viewportHasRenderedContent(in: window, rect: self.visibleViewportFrame(of: current, in: window))
        }
        assertHoldsStill(in: window, "back at the top")
    }

    /// Opens a conversation of `count` finished turns, alternately long and short, at a reading position saved
    /// `offset` points into turn `savedRow`.
    private func openLongConversation(count: Int, savedRow: Int, offset: CGFloat) throws -> UIWindow {
        let model = try makeDetailModel()
        model.readingPosition = SessionReadingPosition(
            rowID: "turn-turn\(savedRow)", offset: offset, followsBottom: false, turnPosition: savedRow
        )
        model.shownAnswer = "turn\(count - 1)"
        model.isSubscribing = true
        let window = try hostTimeline(model: model)
        model.turns = (0..<count).map { index in
            makeTurn(index, replyParagraphs: index.isMultiple(of: 2) ? 14 : 2, replyPrefix: "Reply \(index)")
        }
        model.isSubscribing = false
        waitUntil("history laid out", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window) else { return false }
            return scrollView.contentSize.height > scrollView.bounds.height * 2
        }
        return window
    }

    /// A finished turn whose reply is `blocks` Markdown blocks: bold lines, bullet and numbered lists, paragraphs.
    private func markdownTurn(_ index: Int, blocks: Int) -> TimelineTurn {
        let markdown = (0..<blocks).map { block in
            switch block % 4 {
            case 0: "**Section \(index).\(block)**"
            case 1: "- **First**: a point that wraps across lines on a phone.\n- **Second**: `code` and more.\n- Third"
            case 2: "A paragraph of a few sentences. It wraps across several lines on a phone, a few lines tall."
            default: "1. Numbered item one\n2. Numbered item two, with a longer sentence that wraps"
            }
        }
        return TimelineTurn(
            id: "turn\(index)",
            position: index,
            status: .completed,
            startedAtISO: "2026-12-18T00:00:00.000Z",
            endedAtISO: "2026-12-18T00:00:10.000Z",
            durationSeconds: 10,
            items: [
                .userMessage(
                    id: "u\(index)", text: "Question \(index)", origin: .you(deviceName: nil), attachments: [],
                    timestampISO: "2026-12-18T00:00:00.000Z"),
                .agentMessage(id: "a\(index)", text: markdown.joined(separator: "\n\n"), isStreaming: false),
            ],
            hasUserMessage: true
        )
    }

    private func isAtTheEndWithRowsDrawn(in window: UIWindow) -> Bool {
        window.layoutIfNeeded()
        guard let current = timelineScrollView(in: window) else { return false }
        let (top, bottom, _) = visibleRange(of: current)
        return top < current.contentSize.height && bottom >= current.contentSize.height - CoveTheme.Space.s2
            && bottom <= current.contentSize.height + CoveTheme.Space.s1
            && viewportHasRenderedContent(in: window, rect: visibleViewportFrame(of: current, in: window))
    }

    /// Half a second later the view is where it was, its leading edge at rest.
    private func assertHoldsStill(
        in window: UIWindow, _ label: String, file: StaticString = #filePath, line: UInt = #line
    ) {
        let settled = expectation(description: "settle")
        settled.isInverted = true
        wait(for: [settled], timeout: 0.5)  // check-code: allow-wait staying still has no event to wait for
        guard let before = timelineScrollView(in: window)?.contentOffset else {
            return XCTFail("\(label): no timeline", file: file, line: line)
        }
        let still = expectation(description: "hold still")
        still.isInverted = true
        wait(for: [still], timeout: 0.5)  // check-code: allow-wait staying still has no event to wait for
        guard let scrollView = timelineScrollView(in: window) else {
            return XCTFail("\(label): no timeline", file: file, line: line)
        }
        XCTAssertEqual(
            scrollView.contentOffset.y, before.y, accuracy: 1, "\(label) kept moving", file: file, line: line)
        XCTAssertEqual(
            scrollView.contentOffset.x + scrollView.adjustedContentInset.left, 0, accuracy: 1,
            "\(label) sits sideways", file: file, line: line
        )
    }
}

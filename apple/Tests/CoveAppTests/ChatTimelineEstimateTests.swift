import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Long conversations of tall, uneven turns, each finished turn ending with its Copy reply button. The lazy stack lays
/// out only the rows near the screen and estimates the rest, and the estimates move as rows are laid out: a reading
/// position still comes back and holds still, and a view knocked off either end comes back with its rows drawn
/// (`design/components.md` §6). These failed on an iPhone 17 when the restore aimed at a row's estimated origin and
/// the self-heal at the content's estimated end.
@MainActor
final class ChatTimelineEstimateTests: ChatTimelineTestCase {
    func testASavedReadingPositionComesBackAndHoldsStill() throws {
        for (count, row, offset) in [(30, 2, 12.0), (60, 9, -240.0), (40, 14, 40.0)] {
            let label = "turn \(row) of \(count)"
            let window = try openLongConversation(count: count, savedRow: row, offset: offset)
            defer { window.isHidden = true }

            assertHoldsStill(in: window, label)
            let scrollView = try XCTUnwrap(timelineScrollView(in: window))
            let (top, bottom, _) = visibleRange(of: scrollView)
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

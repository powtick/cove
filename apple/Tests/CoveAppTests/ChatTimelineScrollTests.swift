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

        // Wait until the rebuilt scroll view has laid out with history and landed at the bottom.
        waitUntil("history laid out at bottom", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window),
                scrollView.contentSize.height > scrollView.bounds.height
            else { return false }
            let (_, bottom, _) = self.visibleRange(of: scrollView)
            return bottom >= scrollView.contentSize.height - CoveTheme.Space.s2
                && bottom <= scrollView.contentSize.height + CoveTheme.Space.s1
        }

        // Flush pending main-actor tasks so initial landing has completed before perturbing the offset.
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
}

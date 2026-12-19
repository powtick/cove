import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

@MainActor
final class ChatTimelineInteractionTests: ChatTimelineTestCase {
    func testScrollingWithoutADragLeavesTheEnd() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        // Move inside one tall reply so the jump does not materialize another estimated row.
        model.turns = (0..<20).map { makeTurn($0, replyParagraphs: $0 == 19 ? 24 : 3, replyPrefix: "Reply") }
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window))
        waitUntil("following") {
            list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        flushMainQueue(in: window)
        let y = list.contentOffset.y - 200
        list.setContentOffset(CGPoint(x: 0, y: y), animated: false)
        waitUntil("system scroll paused following") { scroll.showsJump && model.readingPosition != nil }
        flushMainQueue(in: window)
        XCTAssertEqual(list.contentOffset.y, y, accuracy: 1)
        model.turns.append(makeTurn(20, replyParagraphs: 1, replyPrefix: "New reply"))
        waitUntil("new output while reading") { scroll.showsJump && scroll.hasNewOutput }
        XCTAssertEqual(list.contentOffset.y, y, accuracy: 1)
    }

    func testScrollToTopReplacesTheSavedLineBeforeNewOutputAndKeyboard() throws {
        let model = try makeDetailModel()
        let bottom = BottomExtra()
        model.turns = (0..<20).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply") }
        model.readingPosition = SessionReadingPosition(rowID: "turn-turn8", offset: -35, followsBottom: false)
        let window = try hostTimeline(model: model, bottomExtra: bottom)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("saved line") {
            guard let cell = list.cellForItem(at: IndexPath(item: 9, section: 0)) else { return false }
            return abs(cell.frame.minY - self.visibleRange(of: list).top + 35) < 1
        }
        list.setContentOffset(CGPoint(x: 0, y: -list.adjustedContentInset.top), animated: false)
        waitUntil("the first row is now the reading line") { model.readingPosition?.rowID == "turn-turn0" }
        let height = visibleRange(of: list).viewport
        model.turns.append(makeTurn(20, replyParagraphs: 1, replyPrefix: "New reply"))
        bottom.height = 300
        waitUntil("keyboard and new reply") {
            list.numberOfItems(inSection: 0) == 23 && self.visibleRange(of: list).viewport < height - 290
        }
        flushMainQueue(in: window)
        XCTAssertEqual(visibleRange(of: list).top, 0, accuracy: 1)
    }

    func testDragPausesFollowingAndJumpResumesIt() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        model.turns = (0..<24).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)") }
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("at end") {
            list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        let rows = TimelineRows(turns: model.turns, messages: [])
        scroll.phaseChanged(to: .interacting, model: model, rows: rows)
        list.contentOffset.y -= self.visibleRange(of: list).viewport
        waitUntil("reading") { scroll.showsJump }
        scroll.phaseChanged(to: .idle, model: model, rows: rows)
        let saved = try XCTUnwrap(model.readingPosition)
        XCTAssertFalse(saved.followsBottom)
        let y = list.contentOffset.y
        model.turns.append(makeTurn(24, replyParagraphs: 1, replyPrefix: "New output"))
        waitUntil("jump button with new output") { scroll.showsJump && scroll.hasNewOutput }
        XCTAssertEqual(list.contentOffset.y, y, accuracy: 1)
        scroll.followEnd(model)
        waitUntil("jump to end") {
            !scroll.showsJump && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        XCTAssertNil(model.readingPosition)
        XCTAssertFalse(scroll.hasNewOutput)
    }

    func testOpeningAndClosingStepsLeaveTheReadingLineInPlace() throws {
        try checkStepToggle(scrollBeforeReopening: false)
    }

    func testReopeningAfterScrollingPastTheCollapseSpaceKeepsTheCurrentLine() throws {
        try checkStepToggle(scrollBeforeReopening: true)
    }

    private func checkStepToggle(scrollBeforeReopening: Bool) throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        model.turns = (0..<10).map {
            makeTurn($0, replyParagraphs: scrollBeforeReopening && $0 == 9 ? 24 : 1, replyPrefix: "Reply \($0)")
        }
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("at end") {
            list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        let y = list.contentOffset.y
        let height = list.contentSize.height
        scroll.prepareToggle(closing: false)
        model.expandedTurns.insert("turn9")
        waitUntil("step group opens") { list.contentSize.height > height + 1 }
        flushMainQueue(in: window)
        XCTAssertEqual(list.contentOffset.y, y, accuracy: 1)
        scroll.followEnd(model)
        waitUntil("at expanded end") { abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1 }
        let expandedY = list.contentOffset.y
        scroll.prepareToggle(closing: true)
        model.expandedTurns.remove("turn9")
        waitUntil("closed without moving") { scroll.extraHeight > 1 && abs(list.contentOffset.y - expandedY) <= 1 }
        flushMainQueue(in: window)
        XCTAssertEqual(list.contentOffset.y, expandedY, accuracy: 1)
        if !scrollBeforeReopening {
            scroll.followEnd(model)
            waitUntil("collapse space released") {
                abs(list.contentSize.height - height) < 1 && abs(list.contentOffset.y - y) <= 1
            }
            return
        }

        let rows = TimelineRows(turns: model.turns, messages: [])
        scroll.phaseChanged(to: .interacting, model: model, rows: rows)
        list.contentOffset.y = y - 240
        // Scrolling away takes the spacer off screen. Check the reservation now and its actual
        // cell when we return, independently of the list's estimates for offscreen cells.
        waitUntil("collapse space released") { scroll.extraHeight == 0 }
        scroll.phaseChanged(to: .idle, model: model, rows: rows)
        flushMainQueue(in: window)
        XCTAssertEqual(list.contentOffset.y, y - 240, accuracy: 1)
        scroll.phaseChanged(to: .interacting, model: model, rows: rows)
        list.contentOffset.y = y - 100
        flushMainQueue(in: window)
        scroll.phaseChanged(to: .idle, model: model, rows: rows)
        flushMainQueue(in: window)
        let readingY = list.contentOffset.y
        XCTAssertEqual(readingY, y - 100, accuracy: 1)
        let lastTurn = IndexPath(item: model.turns.count, section: 0)
        let closedHeight = try XCTUnwrap(list.cellForItem(at: lastTurn)).frame.height
        scroll.prepareToggle(closing: false)
        model.expandedTurns.insert("turn9")
        waitUntil("expanded again") { (list.cellForItem(at: lastTurn)?.frame.height ?? 0) > closedHeight + 1 }
        flushMainQueue(in: window)
        XCTAssertEqual(list.contentOffset.y, readingY, accuracy: 1)
        scroll.followEnd(model)
        let spacer = IndexPath(item: model.turns.count + 1, section: 0)
        waitUntil("no extra space at the end") {
            guard let cell = list.cellForItem(at: spacer) else { return false }
            return abs(cell.frame.height - CoveTheme.Space.s2) <= 1
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) <= 1
        }
    }

    func testNotificationTargetsReceiptInsideAnOffscreenTurn() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        let receipt = TimelineReceipt(
            id: "receipt-a", interactionID: "ask", decision: .denied(reason: nil),
            source: .named("Mac"), timestampISO: "2026-12-18T00:00:00.000Z")
        model.turns = (0..<18).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)") }
        let body = String(repeating: "A long reply before the receipt. ", count: 130)
        model.turns[5] = TimelineTurn(
            id: "turn5", status: .completed, startedAtISO: "",
            items: [
                .agentMessage(id: "before", text: body, isStreaming: false),
                .receipt(receipt),
                .agentMessage(id: "after", text: body, isStreaming: false),
            ])
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("at end") {
            list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        model.locateNotificationReceipt(receipt.id)
        XCTAssertEqual(model.notificationReceipt?.receiptID, receipt.id)
        waitUntil("receipt in the middle of a long turn") {
            window.layoutIfNeeded()
            guard scroll.target == nil, let cell = list.cellForItem(at: IndexPath(item: 6, section: 0)) else {
                return false
            }
            let top = self.visibleRange(of: list).top
            // Equal replies surround the receipt. Its top is just above the middle of the row, before Copy reply.
            let middle = cell.frame.midY - top
            return middle > 0 && middle < CoveTheme.Size.hit * 3 && top > cell.frame.minY + list.bounds.height
        }
        XCTAssertTrue(scroll.showsJump)
        XCTAssertNil(model.notificationReceipt)
    }

    func testMissingReceiptFallsBackToItsTurnOnOpening() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        let receipt = TimelineReceipt(
            id: "missing", interactionID: "ask", decision: .denied(reason: nil),
            source: .named("Mac"), timestampISO: "2026-12-18T00:00:00.000Z")
        model.turns = (0..<20).map { makeTurn($0, replyParagraphs: 3, replyPrefix: "Reply") }
        let turn = model.turns[5]
        model.turns[5] = TimelineTurn(
            id: turn.id, status: .completed, startedAtISO: "", items: [.receipt(receipt)])
        model.locateNotificationReceipt(receipt.id)
        XCTAssertEqual(model.notificationReceipt?.rowID, turn.scrollID)
        model.turns[5] = turn
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("turn placed and receipt released") {
            guard scroll.target == nil, model.notificationReceipt == nil,
                let cell = list.cellForItem(at: IndexPath(item: 6, section: 0))
            else { return false }
            return abs(cell.frame.minY - self.visibleRange(of: list).top - CoveTheme.Space.s2) <= 1
        }
        list.contentOffset.y += 75
        waitUntil("can read after fallback") { model.readingPosition?.rowID == turn.scrollID }
    }

    func testRemovingTheReadingRowAndClearingTheListReleaseTheAnchor() throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        let turns = (0..<24).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply") }
        model.turns = turns
        model.readingPosition = SessionReadingPosition(rowID: "turn-turn10", offset: -40, followsBottom: false)
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("reading in the middle") { scroll.showsJump && scroll.target == nil }
        model.turns.remove(at: 10)
        waitUntil("reading row gone with first row unchanged") {
            scroll.target == nil && model.readingPosition == nil && !scroll.showsJump
                && list.numberOfItems(inSection: 0) == 25
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        let rows = TimelineRows(turns: model.turns, messages: [])
        scroll.phaseChanged(to: .interacting, model: model, rows: rows)
        list.contentOffset.y -= 200
        flushMainQueue(in: window)
        scroll.phaseChanged(to: .idle, model: model, rows: rows)
        waitUntil("reading again") { model.readingPosition != nil }
        model.turns = []
        waitUntil("cleared") { model.readingPosition == nil && !scroll.showsJump && scroll.target == nil }
        model.turns = turns
        waitUntil("new snapshot follows the end") {
            list.indexPathsForVisibleItems.contains(IndexPath(item: 24, section: 0))
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
    }
}

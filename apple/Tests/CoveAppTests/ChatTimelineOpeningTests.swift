import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Where a conversation opens (`design/components.md` §6): at the start of a final answer this device has not
/// shown yet, else where it was left, else at its end.
@MainActor
final class ChatTimelineOpeningTests: ChatTimelineTestCase {
    func testFirstMessageIsVisibleDuringInitialPlacement() throws {
        let model = try makeDetailModel()
        model.sendingMessages = [
            SendingMessageProjection(id: "first", text: "Start here", attachments: [], timestampISO: model.nowISO)
        ]
        let rows = TimelineRows(turns: [], messages: model.sendingMessages)
        let scroll = TimelineListScroll()
        var opened = false
        let host = UIHostingController(
            rootView: ScrollViewReader { proxy in
                Color.clear.onAppear {
                    scroll.open(model, rows: rows, proxy: proxy)
                    XCTAssertFalse(scroll.landing, "The initial placement must not hide the first bubble")
                    opened = true
                }
            })
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }
        window.rootViewController = host
        window.makeKeyAndVisible()
        waitUntil("opened") { opened }
    }

    func testALongAnswerOpensAtItsStartOnceThenWhereItWasLeft() throws {
        let model = try makeDetailModel()
        model.turns = turns(lastParagraphs: 24)
        let first = try open(model)
        XCTAssertEqual(first.answer, CoveTheme.Space.s2, accuracy: 1)
        XCTAssertGreaterThan(first.below, 200)
        XCTAssertEqual(model.shownAnswer, "turn9")

        let again = try open(model)
        XCTAssertEqual(again.answer, first.answer, accuracy: 1, "left without scrolling")

        let end = try open(model) { $0.followEnd(model) }
        XCTAssertEqual(end.below, 0, accuracy: 1)
        XCTAssertEqual(try open(model).below, 0, accuracy: 1, "read to its end")
    }

    func testAShortAnswerAndARunningTurnOpenAtTheEndAndFollow() throws {
        for running in [false, true] {
            let model = try makeDetailModel()
            model.turns = turns(lastParagraphs: running ? 24 : 0, running: running)
            let shown = try open(model) { _ in
                model.turns.append(self.makeTurn(10, replyParagraphs: 24, replyPrefix: "Next"))
            }
            XCTAssertEqual(shown.below, 0, accuracy: 1, "running \(running)")
        }
    }

    /// The turns of these tests end on 2026-12-18 at 00:00:10. One that had ended when the reader came back opens at
    /// its answer; one that ends in front of them, however soon, moves nothing.
    func testATurnThatEndedOutOfSightShowsItsStartAndOneBeingWatchedDoesNot() throws {
        for (now, comesBack) in [("00:00:11", true), ("00:00:09", true), ("00:00:09", false)] {
            let label = "\(now), back from the background: \(comesBack)"
            let model = try makeDetailModel(now: date("2026-12-18T\(now)Z"))
            model.turns = turns(lastParagraphs: 24, running: true)
            let shown = try open(model) { scroll in
                if comesBack {
                    scroll.leave()
                    scroll.comeBack(to: model)
                }
                scroll.showAnswer(of: model, rows: self.rows(model), active: true)
                model.turns = self.turns(lastParagraphs: 24)
                scroll.showAnswer(of: model, rows: self.rows(model), active: true)
            }
            if now == "00:00:11" {
                XCTAssertEqual(shown.answer, CoveTheme.Space.s2, accuracy: 1, label)
            } else {
                XCTAssertEqual(shown.below, 0, accuracy: 1, label)
            }
            XCTAssertEqual(model.shownAnswer, "turn9", label)
        }
    }

    /// Tapping a notification brings the app back at what it is about, also when the turn has ended since.
    func testANotificationWinsOverTheAnswer() throws {
        let model = try makeDetailModel(now: date("2026-12-18T01:00:00Z"))
        model.turns = turns(lastParagraphs: 24, running: true)
        let receipt = TimelineReceipt(
            id: "receipt", interactionID: "ask", decision: .denied(reason: nil), source: .named("Mac"),
            timestampISO: "2026-12-18T00:00:05.000Z")
        let shown = try open(model) { scroll in
            scroll.leave()
            scroll.comeBack(to: model)
            var turns = self.turns(lastParagraphs: 24)
            turns[4] = self.makeTurn(4, replyParagraphs: 20, replyPrefix: "Reply 4", after: [.receipt(receipt)])
            model.turns = turns
            model.locateNotificationReceipt(receipt.id)
            self.waitUntil("placed at the receipt") { scroll.target?.lineID != nil || !scroll.follows }
            scroll.showAnswer(of: model, rows: self.rows(model), active: true)
        }
        // At the top, less what the list's estimates for the rows below leave to scroll on a tall screen.
        XCTAssertGreaterThanOrEqual(shown.receipt, 0)
        XCTAssertLessThan(shown.receipt, 100)
        XCTAssertEqual(model.shownAnswer, "turn9")
    }

    private func date(_ text: String) -> Date {
        ISO8601DateFormatter().date(from: text) ?? .distantPast
    }

    private func rows(_ model: SessionDetailModel) -> TimelineRows {
        TimelineRows(turns: model.turns, messages: model.sendingMessages)
    }

    private func turns(lastParagraphs: Int, running: Bool = false) -> [TimelineTurn] {
        (0..<10).map { index in
            let turn = makeTurn(
                index, replyParagraphs: index == 9 ? lastParagraphs : 2, replyPrefix: "Reply \(index)")
            guard running, index == 9 else { return turn }
            return TimelineTurn(
                id: turn.id, position: index, status: .running, startedAtISO: turn.startedAtISO, items: turn.items,
                hasUserMessage: true)
        }
    }

    /// Opens a page, lets it settle, runs `then` and lets it settle again. Returns how far the starts
    /// of the last answer and of the receipt are below the title, and how much is left under the screen.
    private func open(
        _ model: SessionDetailModel, then: ((TimelineListScroll) -> Void)? = nil
    ) throws -> (answer: CGFloat, receipt: CGFloat, below: CGFloat) {
        let scroll = TimelineListScroll()
        let window = try hostTimeline(model: model, scroll: scroll, answered: false)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        func settle() {
            waitUntil("settled") { !scroll.landing && scroll.target == nil && !list.visibleCells.isEmpty }
            flushMainQueue(in: window, rounds: 12)
        }
        settle()
        if let then {
            then(scroll)
            settle()
        }
        let range = visibleRange(of: list)
        func top(of id: String) -> CGFloat {
            let line = lines(in: list).first { $0.id == id }
            return line.map { $0.convert($0.bounds, to: list).minY - range.top } ?? -.infinity
        }
        return (top(of: "a9"), top(of: "receipt"), list.contentSize.height - range.bottom)
    }

    private func lines(in view: UIView) -> [TimelineListLine.Line] {
        ((view as? TimelineListLine.Line).map { [$0] } ?? []) + view.subviews.flatMap(lines)
    }
}

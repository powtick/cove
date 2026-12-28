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

    /// The app was in the background when the turn finished; watched to its end it stays there.
    func testComingBackToAFinishedAnswerShowsItsStart() throws {
        for away in [true, false] {
            let model = try makeDetailModel()
            model.turns = turns(lastParagraphs: 24, running: true)
            let shown = try open(model) { scroll in
                scroll.showAnswer(of: model, rows: self.rows(model), active: true)
                if away { scroll.leave() } else { scroll.watchFromNowOn() }
                model.turns = self.turns(lastParagraphs: 24)
                if away { scroll.caughtUp() }
                scroll.showAnswer(of: model, rows: self.rows(model), active: true)
            }
            if away {
                XCTAssertEqual(shown.answer, CoveTheme.Space.s2, accuracy: 1)
            } else {
                XCTAssertEqual(shown.below, 0, accuracy: 1)
            }
            XCTAssertEqual(model.shownAnswer, "turn9")
        }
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

    /// Opens a page, lets it settle, runs `then` and lets it settle again. Returns how far the last answer's start
    /// is below the title and how much of the conversation is left under the screen.
    private func open(
        _ model: SessionDetailModel, then: ((TimelineListScroll) -> Void)? = nil
    ) throws -> (answer: CGFloat, below: CGFloat) {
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
        let line = lines(in: list).first { $0.id == "a9" }
        return (
            line.map { $0.convert($0.bounds, to: list).minY - range.top } ?? -.infinity,
            list.contentSize.height - range.bottom
        )
    }

    private func lines(in view: UIView) -> [TimelineListLine.Line] {
        ((view as? TimelineListLine.Line).map { [$0] } ?? []) + view.subviews.flatMap(lines)
    }
}

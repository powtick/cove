import CoveKit
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

@MainActor
final class ChatTimelineNoticeTests: ChatTimelineTestCase {
    /// An agent's notice wraps in full (`design/components.md` §6 “Agent notices”) instead of being cut in the middle.
    func testAgentNoticeShowsInFullOverMoreLines() throws {
        let oneLine = try noticeRowHeight("Short notice")
        let wrapped = try noticeRowHeight(
            "Compacted while idle, before the prompt cache expired · turn off with \"idleCompaction\": false in settings.json"
        )
        XCTAssertGreaterThan(wrapped, oneLine + 10)
    }

    private func noticeRowHeight(_ text: String) throws -> CGFloat {
        let model = try makeDetailModel()
        model.turns = [
            TimelineTurn(
                id: "notice",
                status: .completed,
                startedAtISO: "2026-12-20T08:52:55.161Z",
                items: [
                    .slashBanner(
                        id: "notice-1",
                        kind: "informational",
                        text: text,
                        timestampISO: "2026-12-20T08:52:55.161Z"
                    )
                ]
            )
        ]
        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        let row = IndexPath(item: 1, section: 0)
        waitUntil("notice row") { list.cellForItem(at: row) != nil }
        flushMainQueue(in: window)
        let cell = try XCTUnwrap(list.cellForItem(at: row))
        return cell.frame.height
    }
}

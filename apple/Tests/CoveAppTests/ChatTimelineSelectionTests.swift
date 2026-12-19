import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

@MainActor
final class ChatTimelineSelectionTests: ChatTimelineTestCase {
    /// components §6: your messages and replies are held to select their text in place; no row adds a menu
    /// that would take the long press.
    func testMessagesUseSystemSelectionWithoutAListMenu() throws {
        let model = try makeDetailModel()
        let messages: [TimelineItem] = [
            .userMessage(id: "u", text: "Question", origin: .you(deviceName: nil), attachments: [], timestampISO: ""),
            .agentMessage(id: "a", text: "Reply", isStreaming: false),
            .asyncMessage(TimelineAsyncMessage(itemID: "m", text: "Async reply"), isStreaming: false),
        ]
        model.turns = messages.map { TimelineTurn(id: $0.id, status: .completed, startedAtISO: "", items: [$0]) }
        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }
        flushMainQueue(in: window)
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)

        // The system selection itself installs a context menu. Ask the list which rows
        // offer an additional menu that would take over the long press.
        for index in messages.indices {
            let path = IndexPath(item: index + 1, section: 0)
            let cell = try XCTUnwrap(list.cellForItem(at: path))
            let text = try XCTUnwrap(selection(in: cell), messages[index].id)
            XCTAssertEqual(text.textInteractionMode, .nonEditable)
            XCTAssertNotNil(text.textInput)
            let view = try XCTUnwrap(text.view)
            let point = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: list)
            let configuration = list.delegate?.collectionView?(
                list, contextMenuConfigurationForItemsAt: [path], point: point)
            XCTAssertNil(configuration, messages[index].id)
        }
    }

    /// components §6 “Reply body”: the icons under a finished turn hang their 44 hit areas below them, starting
    /// right where the reply's text ends, so they sit close without covering it.
    func testTurnActionsSitRightUnderTheReply() throws {
        let model = try makeDetailModel()
        model.turns = ["t", "next"].map { id in
            TimelineTurn(
                id: id, status: .completed, startedAtISO: "",
                items: [
                    .userMessage(
                        id: "u-\(id)", text: "Question", origin: .you(deviceName: nil), attachments: [],
                        timestampISO: ""),
                    .agentMessage(id: "a-\(id)", text: "A reply that ends here.", isStreaming: false),
                ])
        }
        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }
        flushMainQueue(in: window)
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        let cell = try XCTUnwrap(list.cellForItem(at: IndexPath(item: 1, section: 0)))
        let texts = selections(in: cell).compactMap(\.view).map { $0.convert($0.bounds, to: list) }
        let reply = try XCTUnwrap(texts.max { $0.minY < $1.minY })
        // The row is the turn's last line: its hit areas end where the cell's turn gap begins.
        let rowTop = cell.frame.maxY - CoveTheme.Size.turnGap - CoveTheme.Size.hit
        XCTAssertEqual(rowTop, reply.maxY, accuracy: 1)
    }

    private func selection(in view: UIView) -> UITextInteraction? {
        selections(in: view).first
    }

    private func selections(in view: UIView) -> [UITextInteraction] {
        view.interactions.compactMap { $0 as? UITextInteraction } + view.subviews.flatMap { selections(in: $0) }
    }

}

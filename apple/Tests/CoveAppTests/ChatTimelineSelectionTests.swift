import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

@MainActor
final class ChatTimelineSelectionTests: ChatTimelineTestCase {
    func testRepliesUseSystemSelectionAndOnlyTheUserBubbleHasAListMenu() throws {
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

        func selection(in view: UIView) -> UITextInteraction? {
            if let text = view.interactions.compactMap({ $0 as? UITextInteraction }).first {
                return text
            }
            for child in view.subviews {
                if let text = selection(in: child) { return text }
            }
            return nil
        }

        // The system selection itself installs a context menu. Ask the list which rows
        // offer an additional menu that would take over the long press.
        for index in messages.indices {
            let path = IndexPath(item: index + 1, section: 0)
            let cell = try XCTUnwrap(list.cellForItem(at: path))
            let point: CGPoint
            if index == 0 {
                point = CGPoint(x: cell.frame.maxX - CoveTheme.Size.hit, y: cell.frame.minY + CoveTheme.Space.s2)
            } else {
                let text = try XCTUnwrap(selection(in: cell))
                XCTAssertEqual(text.textInteractionMode, .nonEditable)
                XCTAssertNotNil(text.textInput)
                let view = try XCTUnwrap(text.view)
                point = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: list)
            }
            let configuration = list.delegate?.collectionView?(
                list, contextMenuConfigurationForItemsAt: [path], point: point)
            XCTAssertEqual(configuration != nil, index == 0, messages[index].id)
        }
    }
}

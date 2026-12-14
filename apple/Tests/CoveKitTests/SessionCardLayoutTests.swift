import Foundation
import Testing

@testable import CoveKit

struct SessionCardLayoutTests {
    @Test func wrappedComposerDoesNotCrowdOutTheCard() {
        let layout = SessionCardLayout(
            keyboard: true, composing: true, editingCard: false, expanded: true,
            page: 413, composer: 202, gaps: 48, chatLine: 59, restingLimit: 480, minimumCard: 44)
        #expect(layout.limit == 44)
        #expect(layout.limit + layout.composerLimit + 48 + 3 * 59 == 413)
    }

    @Test(arguments: [25.0, 59.0])
    func keyboardBudget(line: Double) {
        func layout(_ composing: Bool = false, editing: Bool = false, expanded: Bool = false, keyboard: Bool = true)
            -> SessionCardLayout
        {
            SessionCardLayout(
                keyboard: keyboard, composing: composing, editingCard: editing, expanded: expanded,
                page: keyboard ? 429 : 724, composer: editing ? 44 : 140, gaps: 48, chatLine: line, restingLimit: 480,
                minimumCard: 44)
        }
        #expect(layout(true).summarizes)
        #expect(!layout(true, expanded: true).summarizes)
        #expect(layout(true, expanded: true).limit + 140 + 48 + 3 * line == 429)
        #expect(layout(editing: true).showsEntry)
        #expect(layout(editing: true).limit + 44 + 48 + 3 * line == 429)
        #expect(!layout(true, keyboard: false).summarizes)
        #expect(layout(keyboard: false).limit == 480)
    }
}

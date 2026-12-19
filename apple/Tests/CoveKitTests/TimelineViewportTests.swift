import Foundation
import Testing

@testable import CoveKit

struct TimelineViewportTests {
    @Test func shortContentHasOnlyOneRestingPosition() {
        let short = TimelineViewport(top: 0, leading: 0, height: 640, contentHeight: 300)
        #expect(!short.outOfBounds)
        #expect(short.maxTop == 0)
        #expect(short.clamp(-90) == 0)
        #expect(short.clamp(50) == 0)
        #expect(TimelineViewport(top: 90, leading: 0, height: 640, contentHeight: 300).outOfBounds)
        #expect(TimelineViewport(top: 0, leading: 16, height: 640, contentHeight: 300).outOfBounds)
    }

    @Test func aCollapseHoldsTheReadingLineOnlyUntilThereIsRoomBelowIt() {
        let closed = TimelineViewport(top: 700, leading: 0, height: 600, contentHeight: 1300)
        #expect(closed.spaceAfterFold(holding: 850, reserved: 0) == 150)
        let held = TimelineViewport(top: 850, leading: 0, height: 600, contentHeight: 1450)
        #expect(held.spaceAfterFold(holding: 850, reserved: 150) == 150)
        #expect(held.spaceAfterFold(holding: 800, reserved: 150) == 100)
        let keyboard = TimelineViewport(top: 850, leading: 0, height: 300, contentHeight: 1450)
        #expect(keyboard.spaceAfterFold(holding: 850, reserved: 150) == 0)
        let short = TimelineViewport(top: 0, leading: 0, height: 600, contentHeight: 350)
        #expect(short.spaceAfterFold(holding: 0, reserved: 0) == 0)
    }

    @Test func keepsTheLineWithinReachOfBothEdges() {
        let viewport = TimelineViewport(top: 800, leading: 0, height: 620, contentHeight: 5000)
        #expect(!viewport.outOfBounds)
        #expect(viewport.clamp(-20) == 0)
        #expect(viewport.clamp(1200) == 1200)
        #expect(viewport.clamp(4700) == 4380)
        #expect(TimelineViewport(top: -120, leading: 0, height: 620, contentHeight: 5000).outOfBounds)
        #expect(TimelineViewport(top: 4600, leading: 0, height: 620, contentHeight: 5000).outOfBounds)
        #expect(!TimelineViewport(top: 4380.5, leading: 0, height: 620, contentHeight: 5000).outOfBounds)
    }
}

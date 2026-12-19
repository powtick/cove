import Foundation
import Testing

@testable import CoveKit

struct TimelineScrollTargetTests {
    @Test func waitsForAMeasuredLineThenGoesThereAndEnds() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 12)
        #expect(target.next(lineY: nil, top: 17_000, maxTop: 18_000) == .wait)
        #expect(target.next(lineY: 1_317, top: 17_000, maxTop: 18_000) == .scroll(top: 1_305))
        // Nothing moved yet: still on its way.
        #expect(target.next(lineY: 1_317, top: 17_000, maxTop: 18_000) == .wait)
        #expect(target.next(lineY: 1_317, top: 1_305.5, maxTop: 18_000) == .done)
    }

    /// The first origin of a row reached by ID is SwiftUI's estimate; the rows above it laid out for real move it.
    @Test func followsALineThatMovesBeforeTheViewGetsThere() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 12)
        #expect(target.next(lineY: 1_317, top: 17_000, maxTop: 18_000) == .scroll(top: 1_305))
        #expect(target.next(lineY: 257, top: 1_305, maxTop: 18_000) == .scroll(top: 245))
        #expect(target.next(lineY: 257, top: 245, maxTop: 18_000) == .done)
    }

    /// A point the scroll view never applied (another scroll still landing took it elsewhere) is asked for again.
    @Test func asksAgainWhenTheViewWentSomewhereElse() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 12)
        #expect(target.next(lineY: 1_317, top: 17_000, maxTop: 18_000) == .scroll(top: 1_305))
        #expect(target.next(lineY: 1_317, top: 1_433, maxTop: 18_000) == .scroll(top: 1_305))
        #expect(target.scrolls == 2)
    }

    @Test func givesUpAfterAFewTriesSoNothingIsHeldForever() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 0)
        for attempt in 0..<TimelineScrollTarget.maxScrolls {
            let line = CGFloat(1_000 + attempt * 100)
            #expect(target.next(lineY: line, top: 0, maxTop: 18_000) == .scroll(top: line))
        }
        #expect(target.next(lineY: 5_000, top: 0, maxTop: 18_000) == .done)
    }

    @Test func aLineNearTheEndStopsWhereTheContentEnds() {
        var target = TimelineScrollTarget(rowID: "turn-29", gap: 12)
        #expect(target.next(lineY: 17_900, top: 0, maxTop: 17_200) == .scroll(top: 17_200))
        #expect(target.next(lineY: 17_900, top: 17_200, maxTop: 17_200) == .done)
    }

    /// A row read halfway sat above the visible top; a receipt sits a little below it.
    @Test func theGapCanPutTheLineAboveTheTop() {
        var halfway = TimelineScrollTarget(rowID: "turn-4", gap: -300)
        #expect(halfway.next(lineY: 2_000, top: 0, maxTop: 18_000) == .scroll(top: 2_300))
        var receipt = TimelineScrollTarget(rowID: "turn-4", receiptID: "r1", gap: 16)
        #expect(receipt.next(lineY: 10, top: 500, maxTop: 18_000) == .scroll(top: 0))
    }

    /// Without a frame the place last asked for stands: asked again if the view went elsewhere, as far as the
    /// content now reaches, and done once the view is there.
    @Test func aRowWhoseFrameWentAwayKeepsItsPlace() {
        var target = TimelineScrollTarget(rowID: "turn-9", gap: -240)
        #expect(target.next(lineY: nil, top: 0, maxTop: 40_000) == .wait)
        #expect(target.next(lineY: 7_442, top: 0, maxTop: 40_000) == .scroll(top: 7_682))
        #expect(target.next(lineY: nil, top: 0, maxTop: 40_000) == .wait)
        #expect(target.next(lineY: nil, top: 7_810, maxTop: 40_000) == .scroll(top: 7_682))
        #expect(target.next(lineY: nil, top: 7_682, maxTop: 40_000) == .done)

        var nearTheEnd = TimelineScrollTarget(rowID: "turn-29", gap: 12)
        #expect(nearTheEnd.next(lineY: 17_900, top: 0, maxTop: 18_000) == .scroll(top: 17_888))
        #expect(nearTheEnd.next(lineY: nil, top: 16_500, maxTop: 16_500) == .done)
    }

    @Test func aRowWithoutAFrameStillWaitsAndAMovingViewRunsOutOfTries() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 0)
        #expect(target.next(lineY: nil, top: 9_000, maxTop: 18_000) == .wait)
        #expect(target.next(lineY: 1_000, top: 9_000, maxTop: 18_000) == .scroll(top: 1_000))
        for attempt in 1..<TimelineScrollTarget.maxScrolls {
            #expect(target.next(lineY: nil, top: CGFloat(5_000 + attempt * 100), maxTop: 18_000) == .scroll(top: 1_000))
        }
        #expect(target.next(lineY: nil, top: 4_000, maxTop: 18_000) == .done)
    }

    @Test func nonFiniteGeometryWaits() {
        var target = TimelineScrollTarget(rowID: "turn-2", gap: 12)
        #expect(target.next(lineY: .infinity, top: 0, maxTop: 18_000) == .wait)
        #expect(target.next(lineY: 100, top: .nan, maxTop: 18_000) == .wait)
    }
}

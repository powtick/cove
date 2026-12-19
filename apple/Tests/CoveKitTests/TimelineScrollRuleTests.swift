import Foundation
import Testing

@testable import CoveKit

struct TimelineScrollRuleTests {
    @Test func offsetPastEndScrollsToBottomWhenFollowing() {
        // Content 5000pt, viewport 620pt, top inset 116pt -> visibleTop 5116 is past content.
        let action = TimelineScrollRule.recoveryAction(
            contentOffsetY: 5000,
            contentHeight: 5000,
            topInset: 116,
            viewportHeight: 620,
            followsLatest: true,
            isInteracting: false,
            isRestoring: false
        )
        #expect(action == .scrollToBottom)

        // Resting where visibleTop == contentHeight, past the furthest top (4380) the content allows.
        let exactEdge = TimelineScrollRule.recoveryAction(
            contentOffsetY: 5000 - 116,
            contentHeight: 5000,
            topInset: 116,
            viewportHeight: 620,
            followsLatest: true,
            isInteracting: false,
            isRestoring: false
        )
        #expect(exactEdge == .scrollToBottom)
    }

    /// Past the content a lazy stack's height is an estimate: back by the edge, which the scroll view finds from the
    /// rows it lays out there, never by a point at the estimated end.
    @Test func offsetPastEndGoesBackToTheBottomEdgeWhenNotFollowing() {
        let action = TimelineScrollRule.recoveryAction(
            contentOffsetY: 5200,
            contentHeight: 5000,
            topInset: 116,
            viewportHeight: 620,
            followsLatest: false,
            isInteracting: false,
            isRestoring: false
        )
        #expect(action == .scrollToBottom)
    }

    @Test func offsetPastTopRecoversAboveContent() {
        let following = TimelineScrollRule.recoveryAction(
            contentOffsetY: -800,
            contentHeight: 5000,
            topInset: 116,
            viewportHeight: 620,
            followsLatest: true,
            isInteracting: false,
            isRestoring: false
        )
        #expect(following == .scrollToBottom)

        let reading = TimelineScrollRule.recoveryAction(
            contentOffsetY: -800,
            contentHeight: 5000,
            topInset: 116,
            viewportHeight: 620,
            followsLatest: false,
            isInteracting: false,
            isRestoring: false
        )
        #expect(reading == .clamp(y: 0))
    }

    @Test func shortContentDoesNotLoopAtRestAndRecoversIfPastEnd() {
        // Resting at top: visible 0..724 covers content 0..320.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: -116,
                contentHeight: 320,
                topInset: 116,
                viewportHeight: 724,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // Minor composer or inset jitter within tolerance stays idle.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: -114.5,
                contentHeight: 320,
                topInset: 116,
                viewportHeight: 724,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // Tiny content shorter than the tolerance itself does not trigger at rest.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: -116,
                contentHeight: 1.5,
                topInset: 116,
                viewportHeight: 724,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // Short content stranded past its own height recovers to its top, its only place.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 320,
                contentHeight: 320,
                topInset: 116,
                viewportHeight: 724,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 320,
                contentHeight: 320,
                topInset: 116,
                viewportHeight: 724,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
    }

    @Test func contentThatFitsGoesBackToItsTopAndLeadingEdge() {
        // A short conversation opened under the title bar and 16 pt to the left: its top sat at the bounds' origin
        // (offset 0 instead of -113) though every row was still on screen, so nothing used to recover it.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: 16,
                contentOffsetY: 0,
                contentHeight: 524,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 0,
                contentHeight: 524,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
        // Sideways alone, at its top.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: 16,
                contentOffsetY: -113,
                contentHeight: 524,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
        // A drag still wins.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 0,
                contentHeight: 524,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: true,
                isInteracting: true,
                isRestoring: false
            ) == .none
        )
    }

    @Test func aLandscapeLeadingInsetIsTheLeadingEdgeNotAnOffset() {
        // Landscape: the column rests at contentOffset.x == -leadingInset, as it rests at -topInset vertically.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: -59,
                leadingInset: 59,
                contentOffsetY: -113,
                contentHeight: 524,
                topInset: 113,
                viewportHeight: 300,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: 0,
                leadingInset: 59,
                contentOffsetY: -113,
                contentHeight: 300,
                topInset: 113,
                viewportHeight: 302,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
    }

    @Test func longContentSidewaysKeepsItsPlaceAndComesBackToTheLeadingEdge() {
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: 16,
                contentOffsetY: 900,
                contentHeight: 5000,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 1013)
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetX: 1,
                contentOffsetY: 900,
                contentHeight: 5000,
                topInset: 113,
                viewportHeight: 602,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
    }

    @Test func insideContentReturnsNoAction() {
        // At bottom resting position (visibleTop 4380, visibleBottom 5000).
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 4264,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // Small inset animation overshoot of 1.5pt at bottom does not trigger.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 4265.5,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // In the middle of history.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 1800,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )

        // Tiny viewport resting at bottom does not trigger within tolerance.
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 4999 - 116,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 1,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
    }

    /// A scroll view never rests past its end; estimates that shrank under the view left it there, partly on the
    /// content's tail by the estimate and showing nothing.
    @Test func restingPartlyPastEitherEndGoesBack() {
        for follows in [true, false] {
            #expect(
                TimelineScrollRule.recoveryAction(
                    contentOffsetY: 4700,
                    contentHeight: 5000,
                    topInset: 116,
                    viewportHeight: 620,
                    followsLatest: follows,
                    isInteracting: false,
                    isRestoring: false
                ) == .scrollToBottom
            )
        }
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: -300,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: false,
                isInteracting: false,
                isRestoring: false
            ) == .clamp(y: 0)
        )
    }

    /// Rows laid out at the end move it on while the size-change anchor holds the estimated one: a following view
    /// on the end, or past it, lands on the new end.
    @Test func aFollowingViewLandsOnAnEndThatMovedOnWithoutIt() {
        func lands(from previous: (CGFloat, CGFloat), to now: (CGFloat, CGFloat), follows: Bool = true) -> Bool {
            TimelineScrollRule.landsOnTheEnd(
                previousTop: previous.0, previousMaxTop: previous.1, top: now.0, maxTop: now.1, followsLatest: follows)
        }
        #expect(lands(from: (20_987, 20_987), to: (20_987, 21_310)))
        #expect(lands(from: (21_887, 21_243), to: (20_481, 20_987)))
        #expect(lands(from: (0, 0), to: (0, 340)))
        // The anchor kept the view on the end, or the view is still within the tolerance of it.
        #expect(!lands(from: (20_987, 20_987), to: (21_310, 21_310)))
        #expect(!lands(from: (20_987, 20_987), to: (20_987, 20_988)))
        // Only the view moved: the status bar or VoiceOver took it up.
        #expect(!lands(from: (20_987, 20_987), to: (0, 20_987)))
        // Reading, or already short of the end before it moved.
        #expect(!lands(from: (20_987, 20_987), to: (20_987, 21_310), follows: false))
        #expect(!lands(from: (12_000, 20_987), to: (12_000, 21_310)))
        #expect(!lands(from: (.nan, 20_987), to: (20_987, 21_310)))
    }

    @Test func draggingReturnsNoAction() {
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 6000,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: true,
                isInteracting: true,
                isRestoring: false
            ) == .none
        )
    }

    @Test func restoringReadingPositionReturnsNoAction() {
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 6000,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: false,
                isInteracting: false,
                isRestoring: true
            ) == .none
        )
    }

    @Test func beforeLayoutReturnsNoAction() {
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 500,
                contentHeight: 0,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: 500,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 0,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
        #expect(
            TimelineScrollRule.recoveryAction(
                contentOffsetY: .nan,
                contentHeight: 5000,
                topInset: 116,
                viewportHeight: 620,
                followsLatest: true,
                isInteracting: false,
                isRestoring: false
            ) == .none
        )
    }
}

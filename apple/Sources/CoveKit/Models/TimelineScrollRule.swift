import Foundation

/// Pure geometry decision for keeping the conversation timeline viewport on its content
/// (`design/components.md` §6).
public enum TimelineScrollRule {
    public enum Action: Equatable, Sendable {
        case none
        /// To the content's bottom edge, which the scroll view finds from the rows it lays out there: a lazy stack's
        /// height is an estimate, and a point at its estimated end can show nothing.
        case scrollToBottom
        /// Put the visible top in content coordinates (`contentOffsetY + topInset`) at `y`, the leading edge at 0:
        /// the content's top, or where the view already is.
        case clamp(y: CGFloat)
    }

    /// Tolerance in points so composer and inset animations do not trigger recovery loops.
    public static let defaultTolerance: CGFloat = 2

    /// Returns a recovery action while the user is not dragging and no reading-position or receipt target is being
    /// restored: when the view rests past the content's end or above its top, wholly or partly (a scroll view never
    /// rests there itself; a lazy stack's estimates that shrink under the view leave it there, showing nothing),
    /// back to that edge, or to the end while following it; when content that fits the viewport is anywhere but at
    /// its top; or when the content sits sideways (`contentOffsetX + leadingInset`, as `contentOffsetY + topInset`
    /// vertically; the conversation never scrolls sideways, only blocks inside it do).
    public static func recoveryAction(
        contentOffsetX: CGFloat = 0,
        leadingInset: CGFloat = 0,
        contentOffsetY: CGFloat,
        contentHeight: CGFloat,
        topInset: CGFloat,
        viewportHeight: CGFloat,
        followsLatest: Bool,
        isInteracting: Bool,
        isRestoring: Bool,
        tolerance: CGFloat = defaultTolerance
    ) -> Action {
        guard !isInteracting, !isRestoring else { return .none }
        guard contentOffsetX.isFinite, leadingInset.isFinite, contentOffsetY.isFinite, contentHeight.isFinite,
            topInset.isFinite, viewportHeight.isFinite
        else {
            return .none
        }
        guard contentHeight > 0, viewportHeight > 0 else { return .none }

        let tol = max(0, tolerance)
        let visibleTop = contentOffsetY + topInset
        let maxTop = max(0, contentHeight - viewportHeight)
        let sideways = abs(contentOffsetX + leadingInset) > tol

        // Content that fits has one place: its top at the viewport's top, its leading edge at the leading edge.
        if contentHeight <= viewportHeight + tol {
            return abs(visibleTop) > tol || sideways ? .clamp(y: 0) : .none
        }

        let isPastBottom = visibleTop > maxTop + tol
        let isPastTop = visibleTop < -tol
        if isPastBottom || (isPastTop && followsLatest) { return .scrollToBottom }
        if isPastTop { return .clamp(y: 0) }
        return sideways ? .clamp(y: min(max(visibleTop, 0), maxTop)) : .none
    }

    /// Whether a view following the end lands on it again: the end (`maxTop`, the visible top that shows it) moved
    /// while the view was on it or past it, and left it short. The size-change anchor holds only the end a lazy stack
    /// estimated, and rows laid out there move the end on without the view. A scroll that moves only the view (the
    /// status bar, VoiceOver), or an end that moves under a view already short of it, is left alone.
    public static func landsOnTheEnd(
        previousTop: CGFloat,
        previousMaxTop: CGFloat,
        top: CGFloat,
        maxTop: CGFloat,
        followsLatest: Bool,
        tolerance: CGFloat = defaultTolerance
    ) -> Bool {
        guard followsLatest, previousTop.isFinite, previousMaxTop.isFinite, top.isFinite, maxTop.isFinite else {
            return false
        }
        let tol = max(0, tolerance)
        return maxTop != previousMaxTop && previousTop >= previousMaxTop - tol && top < maxTop - tol
    }
}

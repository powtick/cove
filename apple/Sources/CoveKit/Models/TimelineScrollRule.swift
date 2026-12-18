import Foundation

/// Pure geometry decision for keeping the conversation timeline viewport on its content
/// (`design/components.md` §6).
public enum TimelineScrollRule {
    public enum Action: Equatable, Sendable {
        case none
        case scrollToBottom
        /// Put the visible top in content coordinates (`contentOffsetY + topInset`) at `y`, the leading edge at 0.
        case clamp(y: CGFloat)
    }

    /// Tolerance in points so composer and inset animations do not trigger recovery loops.
    public static let defaultTolerance: CGFloat = 2

    /// Returns a recovery action while the user is not dragging and no reading-position or receipt target is being
    /// restored: when the visible range does not overlap `[0, contentHeight]` at all, when content that fits the
    /// viewport is anywhere but at its top, or when the content sits sideways (`contentOffsetX + leadingInset`, as
    /// `contentOffsetY + topInset` vertically; the conversation never scrolls sideways, only blocks inside it do).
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
        let visibleBottom = visibleTop + viewportHeight
        let maxTop = max(0, contentHeight - viewportHeight)
        let sideways = abs(contentOffsetX + leadingInset) > tol

        // Content that fits has one place: its top at the viewport's top, its leading edge at the leading edge.
        if contentHeight <= viewportHeight + tol {
            return abs(visibleTop) > tol || sideways ? .clamp(y: 0) : .none
        }

        let isPastBottom = visibleTop >= contentHeight - tol && visibleTop > maxTop + tol
        let isPastTop = visibleBottom <= tol && visibleTop < -tol
        if isPastBottom || isPastTop {
            return followsLatest ? .scrollToBottom : .clamp(y: min(max(visibleTop, 0), maxTop))
        }
        return sideways ? .clamp(y: min(max(visibleTop, 0), maxTop)) : .none
    }
}

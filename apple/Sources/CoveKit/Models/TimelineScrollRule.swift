import Foundation

/// Pure geometry decision for keeping the conversation timeline viewport on its content
/// (`design/components.md` §6).
public enum TimelineScrollRule {
    public enum Action: Equatable, Sendable {
        case none
        case scrollToBottom
        /// Clamp the visible top in content coordinates (`contentOffsetY + topInset`) to `y`.
        case clamp(y: CGFloat)
    }

    /// Tolerance in points so composer and inset animations do not trigger recovery loops.
    public static let defaultTolerance: CGFloat = 2

    /// Returns a recovery action when the visible range does not overlap `[0, contentHeight]` at all
    /// while the user is not dragging and no reading-position or receipt target is being restored.
    public static func recoveryAction(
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
        guard contentOffsetY.isFinite, contentHeight.isFinite, topInset.isFinite, viewportHeight.isFinite else {
            return .none
        }
        guard contentHeight > 0, viewportHeight > 0 else { return .none }

        let tol = max(0, tolerance)
        let visibleTop = contentOffsetY + topInset
        let visibleBottom = visibleTop + viewportHeight
        let maxTop = max(0, contentHeight - viewportHeight)

        let isPastBottom = visibleTop >= contentHeight - tol && visibleTop > maxTop + tol
        let isPastTop = visibleBottom <= tol && visibleTop < -tol
        guard isPastBottom || isPastTop else { return .none }

        if followsLatest {
            return .scrollToBottom
        }
        return .clamp(y: min(max(visibleTop, 0), maxTop))
    }
}

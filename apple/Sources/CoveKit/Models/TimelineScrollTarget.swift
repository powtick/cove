import Foundation

/// Takes the conversation to a line that may not be laid out yet: a saved reading position, or the receipt a
/// notification opened (`design/components.md` §6). A lazy stack knows only the rows near the screen; the rest have
/// estimated heights. So the row is first brought on screen by its ID; once a frame has been measured for the line,
/// the view goes to it; while the rows above settle from estimates to real heights the line moves, and the view
/// follows it a few times at most. The target ends when the view is there, so no point is left behind for the scroll
/// view to apply again on a later size change.
public struct TimelineScrollTarget: Equatable, Sendable {
    public enum Step: Equatable, Sendable {
        /// No measured line yet, or the view is already on its way to the current one.
        case wait
        /// Put the visible top in content coordinates at `top`.
        case scroll(top: CGFloat)
        /// There, or out of tries: release the scroll position.
        case done
    }

    /// How often the view follows a line that moved before it got there.
    static let maxScrolls = 6

    public let rowID: String
    /// A receipt inside the row, whose own origin is the line; `nil` for the row's origin.
    public let receiptID: String?
    /// How far the line stays below the visible top (negative: above it, as in a row read halfway).
    public let gap: CGFloat
    private(set) var scrolls = 0
    private var requestedTop: CGFloat?
    /// The visible top when `requestedTop` was asked for: a view that left it for anywhere else was taken there by
    /// something other than this request, and is asked again.
    private var requestedFrom: CGFloat?

    public init(rowID: String, receiptID: String? = nil, gap: CGFloat) {
        self.rowID = rowID
        self.receiptID = receiptID
        self.gap = gap
    }

    /// The next step for the line's latest measured origin `lineY` in content coordinates, the visible top `top`,
    /// and the furthest top the content allows now, `maxTop`.
    public mutating func next(lineY: CGFloat?, top: CGFloat, maxTop: CGFloat, tolerance: CGFloat = 1) -> Step {
        guard top.isFinite, maxTop.isFinite else { return .wait }
        let wanted: CGFloat
        if let lineY, lineY.isFinite {
            wanted = min(max(0, lineY - gap), max(0, maxTop))
        } else if let requestedTop {
            // A lazy stack drops and re-adds rows as the view moves: without a frame, the place last asked for
            // stands, as far as the content now reaches.
            wanted = min(requestedTop, max(0, maxTop))
        } else {
            // Still being brought on screen by its ID.
            return .wait
        }
        if abs(top - wanted) <= tolerance { return .done }
        if let requestedTop, let requestedFrom, abs(requestedTop - wanted) <= tolerance,
            abs(top - requestedFrom) <= tolerance
        {
            return .wait
        }
        guard scrolls < Self.maxScrolls else { return .done }
        scrolls += 1
        requestedTop = wanted
        requestedFrom = top
        return .scroll(top: wanted)
    }
}

import Foundation

/// Positions in the conversation are measured from the top of the unobscured part of the list.
public struct TimelineViewport: Equatable, Sendable {
    public let top: CGFloat
    public let leading: CGFloat
    public let height: CGFloat
    public let contentHeight: CGFloat

    public init(top: CGFloat, leading: CGFloat, height: CGFloat, contentHeight: CGFloat) {
        self.top = top
        self.leading = leading
        self.height = height
        self.contentHeight = contentHeight
    }

    public var maxTop: CGFloat { max(0, contentHeight - height) }

    public var outOfBounds: Bool {
        abs(top - clamp(top)) > 1 || abs(leading) > 1
    }

    /// The bottom area can change height while a step is folding. Reserve only the space needed
    /// to keep the same visible top, after subtracting any space the last layout already reserved.
    public func spaceAfterFold(holding top: CGFloat, reserved: CGFloat) -> CGFloat {
        guard top > 0 else { return 0 }
        return max(0, top + height - (contentHeight - reserved))
    }

    public func clamp(_ position: CGFloat) -> CGFloat {
        min(max(0, position), maxTop)
    }
}

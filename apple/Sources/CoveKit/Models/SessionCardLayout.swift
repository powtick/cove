import Foundation

/// Available page excludes navigation and the bottom safe area, including the software keyboard.
public struct SessionCardLayout: Equatable, Sendable {
    public let summarizes: Bool
    public let showsEntry: Bool
    public let limit: CGFloat
    public let composerLimit: CGFloat

    public init(
        keyboard: Bool, composing: Bool, editingCard: Bool, expanded: Bool,
        page: CGFloat, composer: CGFloat, gaps: CGFloat, chatLine: CGFloat, restingLimit: CGFloat, minimumCard: CGFloat
    ) {
        summarizes = keyboard && composing && !expanded
        showsEntry = keyboard && editingCard && !composing
        let available = max(0, page - gaps - (keyboard ? 3 * chatLine : 0))
        composerLimit = max(0, available - minimumCard)
        let remaining = max(0, available - min(composer, composerLimit))
        limit = keyboard ? remaining : min(remaining, restingLimit)
    }
}

import AgentBridgeKit

/// The first visible row and its signed distance from the top of the reading area, in points.
/// A negative offset means that the beginning of the row is above the title bar.
public struct SessionReadingPosition: Equatable, Sendable {
    public let rowID: String
    public let offset: Double
    public let followsBottom: Bool
    let turnPosition: Int?

    public init(rowID: String, offset: Double, followsBottom: Bool, turnPosition: Int? = nil) {
        self.rowID = rowID
        self.offset = offset
        self.followsBottom = followsBottom
        self.turnPosition = turnPosition
    }
}

extension SessionDetailModel {
    public var nowISO: String { Timestamp(domainModel.now()).rawValue }

    /// A new snapshot may only include the tail. Stop at the original position even if a rewind removed the row.
    func restoreReadingHistory() async {
        guard let target = readingPosition, !target.followsBottom, let position = target.turnPosition else { return }
        while !Task.isCancelled, readingPosition == target, hasMoreBefore, !isLoadingHistory,
            let cursor = beforeCursor, let first = turns.first?.position, first > position
        {
            await loadOlderHistory()
            guard !historyFailed, beforeCursor != cursor else { return }
        }
    }
}

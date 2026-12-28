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

extension TimelineTurn {
    /// Where a finished turn's final answer starts: the first of the last replies that follow each other.
    /// None while the turn runs, and none when it failed or was stopped.
    public var finalAnswerID: String? {
        guard status == .completed, isTerminal, turnFailure == nil,
            var start = items.lastIndex(where: { $0.answers != nil }), items[start].answers == true
        else { return nil }
        while start > items.startIndex, items[start - 1].answers == true { start -= 1 }
        return items[start].id
    }
}

extension TimelineItem {
    /// Whether this is something the agent says in the end: a reply or a plan, false for an error, nil for the rest.
    fileprivate var answers: Bool? {
        switch self {
        case .agentMessage(_, let text, _): text.isEmpty ? nil : true
        case .asyncMessage(let message, _): message.text.isEmpty ? nil : true
        case .planDocument: true
        case .error: false
        default: nil
        }
    }
}

extension SessionDetailModel {
    /// What is on screen can be from before: the session is still being read, or its hub is away.
    public var isBehind: Bool { isSubscribing || header.isCached || !domainModel.isReachable }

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

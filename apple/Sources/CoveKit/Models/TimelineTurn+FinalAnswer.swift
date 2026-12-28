import Foundation

extension TimelineTurn {
    /// Where a finished turn's final answer starts: the first of the last replies and plans that follow each other.
    /// Notices and empty replies between them don't part them. None while the turn runs, when it failed or was
    /// stopped, and when it ends in an error or says nothing.
    public var finalAnswerID: String? {
        guard status == .completed, isTerminal,
            var index = items.lastIndex(where: { [.answer, .error].contains($0.answerPart) }),
            items[index].answerPart == .answer
        else { return nil }
        var start = index
        while index > items.startIndex, [.answer, .quiet].contains(items[index - 1].answerPart) {
            index -= 1
            if items[index].answerPart == .answer { start = index }
        }
        return items[start].id
    }

    /// Whether it was over by then, on the clock of the device it ran on.
    public func hasEnded(by time: String) -> Bool {
        endedAtISO.map { SessionStatusRules.compareTimestamps($0, time) <= 0 } ?? false
    }
}

extension TimelineItem {
    fileprivate enum AnswerPart { case answer, quiet, error, other }

    fileprivate var answerPart: AnswerPart {
        switch self {
        case .agentMessage(_, let text, _): text.isEmpty ? .quiet : .answer
        case .asyncMessage(let message, _): message.text.isEmpty ? .quiet : .answer
        case .planDocument: .answer
        case .slashBanner: .quiet
        case .error: .error
        default: .other
        }
    }
}

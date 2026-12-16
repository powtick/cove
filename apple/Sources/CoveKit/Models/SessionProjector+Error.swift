extension ProjectedSessionDetail {
    /// Session-level error for the timeline tail, hidden when the last failed turn already renders the same error.
    public var tailErrorMessage: String? {
        SessionProjector.tailErrorMessage(header: header, turns: turns)
    }
}

extension SessionProjector {
    /// Session-level error for the timeline tail (`design/states.md` §1): shown as a fallback unless the last
    /// failed turn already displays the same current error inline (including while a newly started retry turn
    /// is running with no error item before `session_updated` clears `state.error`).
    public static func tailErrorMessage(header: SessionHeaderProjection, turns: [TimelineTurn]) -> String? {
        guard header.dotState == .error, let message = header.errorMessage, !message.isEmpty else {
            return nil
        }
        guard let lastTurn = turns.last else {
            return message
        }
        if lastTurn.status == .failed, lastTurn.showsError(message) {
            return nil
        }
        if lastTurn.status == .running, !lastTurn.hasErrorItem,
            let previousTurn = turns.dropLast().last,
            previousTurn.status == .failed, previousTurn.showsError(message)
        {
            return nil
        }
        return message
    }
}

extension ProjectedSessionDetail {
    /// Session-level error details for the timeline tail, hidden when any loaded turn renders the same error.
    public var tailErrorDetails: String? {
        SessionProjector.tailErrorDetails(header: header, turns: turns)
    }
}

extension SessionProjector {
    /// Formats an error code and message for the expandable Details block, matching desktop `ErrorCard`.
    public static func errorDetails(name: String, message: String) -> String {
        [name, message].filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// Session-level error details for the timeline tail (`design/states.md` §1): shown as a fallback
    /// only when `state.error` is set and no loaded, visible main-timeline turn already shows the same error.
    public static func tailErrorDetails(header: SessionHeaderProjection, turns: [TimelineTurn]) -> String? {
        guard header.dotState == .error else { return nil }
        let name = header.errorName ?? ""
        let message = header.errorMessage ?? ""
        guard !name.isEmpty || !message.isEmpty else { return nil }
        if turns.contains(where: { $0.showsError(name: name, message: message) }) {
            return nil
        }
        return errorDetails(name: name, message: message)
    }
}

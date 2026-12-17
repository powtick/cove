import Foundation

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

    /// Headline for a turn or session failure outside the process fold without leaking raw error codes.
    public static func turnFailureSentence(name: String, message: String) -> String {
        if name == "agent_exited" {
            return NSLocalizedString("Couldn't continue: the process quit unexpectedly", comment: "Error")
        }
        let firstLine =
            message.split(whereSeparator: \.isNewline).first
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        if !firstLine.isEmpty, firstLine != name, !isRawErrorIdentifier(firstLine) {
            return String(
                format: NSLocalizedString("This turn failed: %@", comment: "Error"),
                firstLine
            )
        }
        return NSLocalizedString("This turn failed", comment: "Error")
    }

    private static func isRawErrorIdentifier(_ text: String) -> Bool {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_.:-"))
        return text.unicodeScalars.allSatisfy { allowed.contains($0) }
    }

    static func errorsMatch(name: String, message: String, otherName: String, otherMessage: String) -> Bool {
        if !message.isEmpty || !otherMessage.isEmpty { return message == otherMessage }
        return name == otherName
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

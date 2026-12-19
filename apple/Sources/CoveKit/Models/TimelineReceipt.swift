import Foundation

/// Resolved interaction receipt written inline in the conversation (`components.md` §6“Receipts”): what was decided
/// and by whom; the App writes the words.
public struct TimelineReceipt: Identifiable, Hashable, Sendable {
    static func identifier(request: String, occurrence: String) -> String {
        "receipt-\(request)-\(occurrence)"
    }

    public enum Decision: Hashable, Sendable {
        case allowedOnce
        /// Options chosen, by their labels (a permission scope, a plan option, a question's answers).
        case chose([String])
        /// A question answered in words.
        case answered(String)
        case denied(reason: String?)
        case filled(formTitle: String)
        /// A question set answered: each question with its answer, `nil` where it was skipped.
        case answeredQuestions([QuestionAnswer])
        /// The question was put away with ×.
        case notAnswered
        /// Nobody chose: the session closed or the agent took the request back.
        case cancelled
        case cancelledBecause(InteractionCancelReason)
    }

    /// One question of an answered set and what was answered (labels and words), `nil` when it was skipped.
    public struct QuestionAnswer: Hashable, Sendable {
        public let question: String
        public let answer: String?

        public init(question: String, answer: String?) {
            self.question = question
            self.answer = answer
        }
    }

    /// Where the decision came from (the end that made it, never the device being looked at).
    public enum Source: Hashable, Sendable {
        /// A device's name, or the title of the session whose agent answered.
        case named(String)
        case peer(SessionPeer)
        case terminal
        case timeout
    }

    public let id: String
    public let interactionID: String
    public let decision: Decision
    public let source: Source?
    public let timestampISO: String

    public init(id: String, interactionID: String, decision: Decision, source: Source?, timestampISO: String) {
        self.id = id
        self.interactionID = interactionID
        self.decision = decision
        self.source = source
        self.timestampISO = timestampISO
    }
}

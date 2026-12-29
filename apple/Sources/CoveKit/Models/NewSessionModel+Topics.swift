import AgentBridgeKit
import Foundation

/// What a new session is opened for (docs/architecture/topics.md §4).
public enum SessionPurpose: Hashable, Sendable {
    case itself
    /// To be the main session of a new topic with this name.
    case topic(name: String)
    /// To take the place of a topic's main session, the one last read.
    case replace(topic: String, main: String)

    /// A topic can start without a first message.
    var needsMessage: Bool { if case .topic = self { false } else { true } }

    /// Whether another device gave the topic its next main session first.
    func lostToAnother(_ error: any Error) -> Bool {
        guard case .replace = self else { return false }
        return SessionFailure.rpcError(error)?.matches(.conflict) == true
    }
}

extension NewSessionModel {
    /// Starts over for a topic, at `session`'s place when one is given; nothing of the page's own draft comes along.
    func begin(_ purpose: SessionPurpose, in domainID: String, at session: NewSessionStart?, text: String = "") {
        draftRestored = true
        reset()
        self.purpose = purpose
        self.domainID = domainID
        draftText = text
        switch session {
        case .place(let id):
            entry = .home
            sourceSessionID = id
        case .again(let id):
            entry = .session(id)
            sourceSessionID = id
        case nil:
            entry = .home
            sourceSessionID = nil
        }
    }
}

/// Where a topic's session starts: only at another's place, or with its agent too.
enum NewSessionStart {
    case place(ScopedSessionID)
    case again(ScopedSessionID)
}

extension SessionFailure {
    /// The main session was replaced on another device. When both had started, this one stays in the topic.
    static func replacedElsewhere(_ error: any Error) -> SessionFailure {
        let started = rpcError(error)?.data?.session != nil
        return SessionFailure(action: started ? .replacedKept : .replaced, reason: nil, details: details(of: error))
    }
}

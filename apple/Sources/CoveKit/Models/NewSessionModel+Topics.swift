import AgentBridgeKit
import Foundation

/// What a new session is opened for (docs/architecture/topics.md §4).
public enum SessionPurpose: Hashable, Sendable {
    case itself
    /// To be the main session of a new topic with this name; empty, it takes the first words of the message.
    case topic(name: String)
    /// To take the place of a topic's main session, the one last read.
    case replace(topic: String, main: String)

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

/// The page a topic is started on (design/topics.md §4): the new-session page with the topic's name at its top.
extension NewSessionModel {
    /// The hub takes no longer name.
    static let longestTopicName = 80

    public var startsTopic: Bool { if case .topic = purpose { true } else { false } }

    var replacingHome: TopicHome? {
        guard case .replace(let id, _) = purpose, domain?.hasTopicHomes == true else { return nil }
        return domain?.topics[id]?.home
    }

    public var usesTopicHome: Bool {
        switch purpose {
        case .itself: false
        case .topic: domain?.hasTopicHomes == true
        case .replace: replacingHome != nil
        }
    }

    var movesHome: Bool {
        guard let home = replacingHome, home.ready, let device = target?.deviceID else { return false }
        return home.device != device
    }

    var homeAway: Bool {
        guard movesHome, let home = replacingHome else { return false }
        return domain?.deviceAvailable(home.device) != true
    }

    /// The name written for the topic.
    public var topicName: String {
        get { if case .topic(let name) = purpose { name } else { "" } }
        set { if startsTopic { purpose = .topic(name: newValue) } }
    }

    /// The one it gets when none is written: the first words of the message.
    var defaultTopicName: String { AutomationText.name(from: draftText) }

    /// What the topic is going to be called; nil while neither a name nor a message is written.
    public var settledTopicName: String? {
        [topicName.trimmingCharacters(in: .whitespacesAndNewlines), defaultTopicName].first { !$0.isEmpty }
    }

    /// What the session is opened for, the topic's name settled.
    var settledPurpose: SessionPurpose {
        guard startsTopic else { return purpose }
        let name = settledTopicName ?? NSLocalizedString("Untitled", comment: "An automation")
        return .topic(name: String(name.prefix(Self.longestTopicName)))
    }

    var settledRepos: [TopicRepoInput]? {
        guard startsTopic, usesTopicHome, let domainID else { return nil }
        return (repoDrafts[domainID] ?? []).map(\.input)
    }

    /// Whether there is something to come back to: a message written, or on its way.
    public var isUnderWay: Bool {
        domain != nil && (isCreating || hasDraft || repoDrafts.values.contains { !$0.isEmpty })
    }

    /// The domains the topic can be in; none on any other page.
    public var topicDomains: [DomainModel] {
        startsTopic ? coordinator?.appStore.domains.filter { $0.hasModule(.topics) } ?? [] : []
    }

    /// Another domain: at the place looked at last there. The text goes along; files are on the other domain's hub.
    public func chooseDomain(_ id: String) {
        guard id != domainID else { return }
        let text = draftText
        begin(purpose, in: id, at: coordinator?.appStore.lastViewed(in: id).map { .place($0) }, text: text)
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

import CoveKit
import Foundation

/// Navigation destinations pushed on compact layouts (iPhone) or displayed in detail column on iPad.
enum AppRoute: Hashable {
    case session(ScopedSessionID)
    case newSession
    case join
    case module(HomeModuleDestination)
    /// Settings → About, opened by “Update App” too.
    case about
    case automation(ScopedTaskID)
    /// `setsUp`: just installed, so what it still needs from a person follows by itself.
    case plugin(ScopedPluginID, setsUp: Bool = false)
    case pluginOffer(ScopedOfferID)
    /// Who sent out whom in a topic.
    case topicTree(ScopedTopicID)
    case topicRepositories(ScopedTopicID)
    /// Where a topic is started.
    case newTopic
    /// Where a topic's next main session is started.
    case replaceMain(ScopedTopicID)

    var startsSession: Bool {
        switch self {
        case .newSession, .newTopic, .replaceMain: true
        default: false
        }
    }

    /// The domain whose page it is.
    var domainID: String? {
        switch self {
        case .session(let id): id.domainID
        case .automation(let id): id.domainID
        case .plugin(let id, _): id.domainID
        case .pluginOffer(let id): id.domainID
        case .topicTree(let id), .topicRepositories(let id), .replaceMain(let id): id.domainID
        case .newSession, .newTopic, .join, .module, .about: nil
        }
    }

    /// A session, a topic's tree and the pages that start a session have the whole screen: they lie over the tabs, bars and all.
    var coversTabs: Bool {
        switch self {
        case .session, .newSession, .topicTree, .topicRepositories, .newTopic, .replaceMain: true
        case .automation, .plugin, .pluginOffer, .join, .module, .about: false
        }
    }
}

extension [AppRoute] {
    /// The session on screen, or the one the page on top was opened from.
    var lastSession: ScopedSessionID? {
        for case .session(let id) in reversed() { return id }
        return nil
    }

    /// Closes the first page that matches and all that lies over it.
    mutating func cut(from first: (AppRoute) -> Bool) {
        if let at = firstIndex(where: first) { removeSubrange(at...) }
    }
}

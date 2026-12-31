import AgentBridgeKit
import Foundation
import Observation

/// One domain's two independent selections. Switching menus keeps the other pick.
public struct EventDestination: Hashable, Sendable {
    public enum Kind: Hashable, Sendable, Identifiable {
        case session, topic
        public var id: Self { self }
    }
    public enum Mode: Hashable, Sendable { case newSession, newTopic, session, topic, same }
    public struct Choice: Hashable, Sendable, Identifiable {
        public let id: String
        public let title: String
        public let detail: String
        public let agent: String?
        public let lead: String?

        init(id: String, title: String, lead: String? = nil) {
            self.id = id
            self.title = title
            detail = ""
            agent = nil
            self.lead = lead
        }

        init(_ previous: PluginEventsResult.Destinations.Previous) {
            id = previous.id
            title = previous.title
            detail = (previous.kind == .topic ? previous.repo : previous.device) ?? ""
            agent = previous.agent
            lead = previous.lead
        }

        init(_ topic: SessionTopic) {
            id = topic.id
            title = topic.name
            detail = topic.repo ?? ""
            agent = nil
            lead = topic.mainSession
        }

        init(_ session: CoveSession, device: String) {
            id = session.summary.id
            title = session.summary.title ?? session.summary.workspace?.name ?? ""
            detail = device
            agent = session.summary.agent.id
            lead = nil
        }
    }
    public var mode: Mode = .newSession
    public var session: Choice?
    public var topic: Choice?
    public init() {}
    /// Where the last events of a thread went; a new session when nowhere, or where that is over.
    init(_ previous: PluginEventsResult.Destinations.Previous?) {
        guard let previous else { return }
        select(.init(previous), for: previous.kind == .topic ? .topic : .session)
    }
    public mutating func select(_ choice: Choice, for kind: Kind) {
        switch kind {
        case .session:
            session = choice
            mode = .session
        case .topic:
            topic = choice
            mode = .topic
        }
    }
    public var selected: Choice? {
        switch mode {
        case .session: session
        case .topic: topic
        default: nil
        }
    }
}

/// Which kinds there are any of: what can be picked is known before the menu opens.
public struct EventOffers: Hashable, Sendable {
    public var sessions = false
    public var topics = false
    public init(sessions: Bool = false, topics: Bool = false) { (self.sessions, self.topics) = (sessions, topics) }
}

extension AppCoordinator {
    /// What a form can offer. An event's card has it from the event.
    public func destinationOffers(in domain: DomainModel) async -> EventOffers {
        #if DEBUG
            if inbox.sampleEvents != nil {
                return .init(sessions: !domain.sessions.isEmpty, topics: !domain.topics.isEmpty)
            }
        #endif
        guard let client = client(for: domain.id) else { return .init() }
        let sessions = try? await client.call(
            CoveOps.sessionList, .init(includeArchived: true, agentsOnly: true, limit: 1))
        let topics =
            domain.hasModule(.topics)
            ? try? await client.call(CoveOps.topicList, .init(recent: true, agentsOnly: true, limit: 1)) : nil
        return .init(sessions: sessions?.items.isEmpty == false, topics: topics?.items.isEmpty == false)
    }

    public func destinations(
        in domain: DomainModel, kind: EventDestination.Kind, query: String = "", after: String? = nil,
        session: String? = nil
    ) async throws -> (items: [EventDestination.Choice], next: String?) {
        #if DEBUG
            if let sample = inbox.sampleEvents {
                return (sample.destinations(in: domain, kind: kind, query: query, session: session), nil)
            }
        #endif
        guard let client = client(for: domain.id) else { throw CoveCallError.notConnected }
        switch kind {
        case .topic:
            let result = try await client.call(
                CoveOps.topicList, .init(query: query, recent: true, agentsOnly: true, after: after, limit: 24))
            return (result.items.map(EventDestination.Choice.init), result.next)
        case .session:
            let result = try await client.call(
                CoveOps.sessionList,
                .init(
                    includeArchived: session != nil || !query.isEmpty, session: session, query: query, recent: true,
                    agentsOnly: true, after: after, limit: 24))
            return (
                result.items.map { EventDestination.Choice($0, device: domain.devices[$0.device]?.name ?? "") },
                result.next
            )
        }
    }
}

/// The sessions or topics there are, the last active first. The hub searches: what it found before stands until its
/// next answer, and an answer to an older query is dropped.
@MainActor @Observable
public final class DestinationList {
    typealias Page = (items: [EventDestination.Choice], next: String?)
    public let kind: EventDestination.Kind
    /// The current one leads where the first page does not have it.
    private let selected: EventDestination.Choice?
    public private(set) var items: [EventDestination.Choice] = []
    public private(set) var loaded = false
    public private(set) var failure: PluginFailure?
    private var query = ""
    private var next: String?
    private var turn = 0
    private var following = false
    private let read: (_ query: String, _ after: String?) async throws -> Page

    public convenience init(
        _ kind: EventDestination.Kind, selected: EventDestination.Choice?, in domain: DomainModel,
        using coordinator: AppCoordinator
    ) {
        self.init(kind, selected: selected) { query, after in
            try await coordinator.destinations(in: domain, kind: kind, query: query, after: after)
        }
    }

    init(
        _ kind: EventDestination.Kind, selected: EventDestination.Choice?,
        read: @escaping (_ query: String, _ after: String?) async throws -> Page
    ) {
        (self.kind, self.selected, self.read) = (kind, selected, read)
    }

    public func search(_ text: String) async {
        query = text.trimmingCharacters(in: .whitespacesAndNewlines)
        following = false
        await load(after: nil)
    }

    /// Reads on when the last one comes into view.
    public func reached(_ item: EventDestination.Choice) async {
        guard let next, items.last?.id == item.id, !following else { return }
        following = true
        await load(after: next)
        following = false
    }

    private func load(after: String?) async {
        turn += 1
        let (asked, query) = (turn, query)
        do {
            let page = try await read(query, after)
            guard asked == turn else { return }
            let before = after == nil ? [] : items
            let known = Set(before.map(\.id))
            items = before + page.items.filter { !known.contains($0.id) }
            if after == nil, query.isEmpty, let selected, !items.contains(where: { $0.id == selected.id }) {
                items.insert(selected, at: 0)
            }
            next = page.next
            loaded = true
            failure = nil
        } catch {
            guard asked == turn, !Task.isCancelled else { return }
            failure = PluginFailure(error)
        }
    }
}

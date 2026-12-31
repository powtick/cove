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

extension AppCoordinator {
    fileprivate func hasArchivedAgent(in domain: DomainModel) async throws -> Bool {
        guard let client = client(for: domain.id) else { return false }
        let page = try await client.call(CoveOps.sessionList, .init(includeArchived: true, agentsOnly: true, limit: 1))
        return !page.items.isEmpty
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

/// Keep the first page for the presence check and reuse it when opening the picker.
@MainActor @Observable
public final class DestinationList {
    public let kind: EventDestination.Kind
    public private(set) var items: [EventDestination.Choice] = []
    public private(set) var available = false
    public private(set) var failed = false
    public private(set) var loading = false
    private var query = ""
    private var next: String?
    private var version = 0
    private var first: (items: [EventDestination.Choice], next: String?)?
    public init(_ kind: EventDestination.Kind) { self.kind = kind }

    public func search(_ query: String, in domain: DomainModel, using coordinator: AppCoordinator) async {
        version += 1
        self.query = query
        failed = false
        loading = false
        next = nil
        if query.isEmpty, let first {
            items = first.items
            next = first.next
            return
        }
        items = []
        await load(in: domain, using: coordinator)
    }

    public func reached(_ item: EventDestination.Choice, in domain: DomainModel, using coordinator: AppCoordinator)
        async
    {
        guard next != nil, items.last?.id == item.id, !loading else { return }
        await load(in: domain, using: coordinator)
    }

    private func load(in domain: DomainModel, using coordinator: AppCoordinator) async {
        let token = version
        loading = true
        defer { if version == token { loading = false } }
        do {
            let result = try await coordinator.destinations(in: domain, kind: kind, query: query, after: next)
            guard version == token, !Task.isCancelled else { return }
            if query.isEmpty, next == nil {
                first = result
                available = !result.items.isEmpty
                if !available, kind == .session {
                    let any = try await coordinator.hasArchivedAgent(in: domain)
                    guard version == token, !Task.isCancelled else { return }
                    available = any
                }
            }
            let ids = Set(items.map(\.id))
            items += result.items.filter { !ids.contains($0.id) }
            next = result.next
        } catch { if version == token && !Task.isCancelled { failed = true } }
    }
}

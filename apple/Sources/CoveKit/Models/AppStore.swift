import Foundation
import Observation

/// Top-level observable coordinator across all configured domains on this iOS / iPadOS device.
@MainActor
@Observable
public final class AppStore {
    public private(set) var domains: [DomainModel] = []
    /// The domains the pages list, in join order: all of them, or the filtered one. Every page that shows domains
    /// reads them here. It only decides what a list shows: dots, counts and notifications go on over every domain.
    public var shownDomains: [DomainModel] {
        guard let scopeID else { return domains }
        return domains.filter { $0.id == scopeID }
    }
    /// The domain filter's choice (design/modules.md §1 “Domain filter”), kept while its domain is joined.
    public private(set) var chosenScope: String?
    /// Whether there is anything to filter: with one domain the filter isn't there.
    public var hasDomainFilter: Bool { domains.count > 1 }
    /// The domain every page is narrowed to; nil for all of them.
    public var scopeID: String? {
        hasDomainFilter && domains.contains { $0.id == chosenScope } ? chosenScope : nil
    }
    /// The domain the app works in: the one of the session, task or device opened last (the first joined at
    /// launch). It decides only where the general New Session and a new task go while no domain is filtered
    /// (design/modules.md §1 “Domains”).
    public private(set) var selectedDomainID: String?
    public var currentDomain: DomainModel? { selectedDomainID.flatMap(domain(id:)) }
    /// Where the general New Session goes.
    public var newSessionDomainID: String? { scopeID ?? selectedDomainID }
    private var lastViewed: [String: ScopedSessionID] = [:]
    /// The session list's first visible row, to come back to.
    public var homeTopRow: String?
    public var archiveExpanded = false

    public var activeSessionID: ScopedSessionID? {
        didSet {
            if let activeSessionID { lastViewed[activeSessionID.domainID] = activeSessionID }
        }
    }
    /// The session looked at last in the domain New Session goes to, kept after its page closes: where it starts.
    public var lastViewedSessionID: ScopedSessionID? { newSessionDomainID.flatMap { lastViewed[$0] } }
    func lastViewed(in domain: String) -> ScopedSessionID? { lastViewed[domain] }

    public init(domains: [DomainModel] = []) {
        self.domains = domains
        selectedDomainID = domains.first?.id
    }

    public func select(_ id: String) {
        guard domain(id: id) != nil else { return }
        selectedDomainID = id
        if activeSessionID?.domainID != id { activeSessionID = nil }
    }

    /// Narrows every page to one domain, or shows them all (nil).
    func setScope(_ id: String?) {
        chosenScope = id
    }

    /// Returns the domain model matching an id, if present.
    public func domain(id: String) -> DomainModel? {
        domains.first { $0.id == id }
    }

    /// Adds or replaces a domain model while preserving stable ordering.
    public func upsert(_ model: DomainModel) {
        if let index = domains.firstIndex(where: { $0.id == model.id }) {
            domains[index] = model
        } else {
            domains.append(model)
            if selectedDomainID == nil { select(model.id) }
        }
    }

    /// Removes a domain and clears any selection pointing into it.
    public func removeDomain(id: String) {
        domains.removeAll { $0.id == id }
        if selectedDomainID == id {
            selectedDomainID = domains.first?.id
        }
        if activeSessionID?.domainID == id {
            activeSessionID = nil
        }
        lastViewed[id] = nil
        if chosenScope == id { chosenScope = nil }
    }

    /// Whether some joined domain's hub has a module on: with none its entry is not there (design/modules.md).
    public func hasModule(_ module: HubModule) -> Bool {
        domains.contains { $0.hasModule(module) }
    }

    /// Whether there are topics to show: some joined domain's hub has them, or had them when it was last read.
    public var hasTopics: Bool {
        domains.contains { $0.hello == nil ? !$0.topics.isEmpty : $0.hasModule(.topics) }
    }

    public func topicList(layout: NavigationLayout) -> TopicList {
        TopicList(domains.flatMap(\.topicEntries), layout: layout, domain: scopeID)
    }

    public func topic(_ id: ScopedTopicID) -> TopicEntry? {
        guard let domain = domain(id: id.domainID) else { return nil }
        return domain.topics[id.topicID].map { TopicEntry(domain: domain, topic: $0) }
    }

    /// The topic a session is in, open or closed.
    public func topic(of session: ScopedSessionID) -> TopicEntry? {
        guard let domain = domain(id: session.domainID) else { return nil }
        if let row = domain.sessions[session.sessionID] {
            return row.topic.flatMap { topic(ScopedTopicID(domainID: session.domainID, topicID: $0)) }
        }
        // The creation reply can name the main session before the session list has its row.
        return domain.topics.values.first { $0.mainSession == session.sessionID }.map {
            TopicEntry(domain: domain, topic: $0)
        }
    }

    /// How many sessions wait for the user or failed in the domains whose hub has no inbox to say so: in topics, and in
    /// none.
    public var calls: (topics: Int, sessions: Int) {
        let untold = domains.filter { !$0.hasModule(.inbox) }
        let calling = untold.flatMap(\.sessionListEntries).filter {
            $0.archivedAt == nil && $0.hasChat && ($0.dotState == .waiting || $0.dotState == .error)
        }
        let inside = calling.count { $0.topic.flatMap(topic) != nil }
        return (inside, calling.count - inside)
    }

    /// Settings span all domains. Until the first hello, a cached domain has no module list yet.
    public var notificationDomains: [DomainModel] {
        domains.filter { $0.hello?.modules.contains(.push) != false }
    }

    /// The shown domains' sessions and worktrees (active and archived) in one tree, ids qualified by domain.
    public func mergedSessionTree(
        retainedInPlace: Set<ScopedSessionID> = []
    ) -> MergedSessionTree {
        Self.tree(of: shownDomains, retainedInPlace: retainedInPlace)
    }

    /// How many sessions a search finds in each domain the filter hides, in join order; a domain without hits is left out.
    public func hitsElsewhere(_ query: String) -> [(domain: DomainModel, count: Int)] {
        guard let scopeID, !query.isEmpty else { return [] }
        return domains.filter { $0.id != scopeID }.compactMap { domain in
            let found = SessionNavigation.build(
                sources: [domain.navigationSource], tree: Self.tree(of: [domain]), layout: NavigationLayout(),
                query: query)
            let listed = found.devices.flatMap(\.repos).flatMap(\.sessions)
            let count = listed.count + found.archived.count
            return count > 0 ? (domain, count) : nil
        }
    }

    private static func tree(
        of domains: [DomainModel], retainedInPlace: Set<ScopedSessionID> = []
    ) -> MergedSessionTree {
        let tree = SessionTreeBuilder.build(
            sessions: domains.flatMap(\.sessionListEntries),
            worktrees: domains.flatMap(\.worktreeListEntries),
            retainedInPlace: retainedInPlace
        )
        return tree.ordered(by: domains.flatMap(\.projectHeaders))
    }

    /// What the session list reads from each shown domain, in join order.
    public var navigationSources: [NavigationSource] { shownDomains.map(\.navigationSource) }

    /// The session list as this client orders it (components §1). `only`: the repository it is narrowed to.
    public func navigation(
        layout: NavigationLayout, query: String = "", only: String? = nil, retainedInPlace: Set<ScopedSessionID> = []
    ) -> SessionNavigation {
        SessionNavigation.build(
            sources: navigationSources, tree: mergedSessionTree(retainedInPlace: retainedInPlace), layout: layout,
            query: query, only: only, every: scopeID == nil ? nil : domains.map(\.navigationSource))
    }
}

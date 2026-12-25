import Foundation
import Observation

/// Top-level observable coordinator across all configured domains on this iOS / iPadOS device.
@MainActor
@Observable
public final class AppStore {
    public private(set) var domains: [DomainModel] = []
    /// The domains the pages list, in join order. Every page that shows domains reads them here. It only decides
    /// what a list shows: dots, counts and notifications go on over every domain.
    public var shownDomains: [DomainModel] { domains }
    /// The domain the app works in: the one of the session, task or device opened last (the first joined at
    /// launch). It decides only where the general New Session and a new task go (design/modules.md §1 “Domains”).
    public private(set) var selectedDomainID: String?
    public var currentDomain: DomainModel? { selectedDomainID.flatMap(domain(id:)) }
    private var lastViewed: [String: ScopedSessionID] = [:]
    /// The session list's first visible row, to come back to.
    public var homeTopRow: String?
    public var archiveExpanded = false

    public var activeSessionID: ScopedSessionID? {
        didSet {
            if let activeSessionID { lastViewed[activeSessionID.domainID] = activeSessionID }
        }
    }
    /// The session looked at last, kept after its page closes: where New Session starts.
    public var lastViewedSessionID: ScopedSessionID? { selectedDomainID.flatMap { lastViewed[$0] } }

    public init(domains: [DomainModel] = []) {
        self.domains = domains
        selectedDomainID = domains.first?.id
    }

    public func select(_ id: String) {
        guard domain(id: id) != nil else { return }
        selectedDomainID = id
        if activeSessionID?.domainID != id { activeSessionID = nil }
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
    }

    /// Whether some joined domain's hub has a module on: with none its entry is not there (design/modules.md).
    public func hasModule(_ module: HubModule) -> Bool {
        domains.contains { $0.hasModule(module) }
    }

    /// Settings span all domains. Until the first hello, a cached domain has no module list yet.
    public var notificationDomains: [DomainModel] {
        domains.filter { $0.hello?.modules.contains(.push) != false }
    }

    /// Every joined domain's sessions and worktrees (active and archived) in one tree, ids qualified by domain.
    public func mergedSessionTree(
        retainedInPlace: Set<ScopedSessionID> = []
    ) -> MergedSessionTree {
        let tree = SessionTreeBuilder.build(
            sessions: domains.flatMap(\.sessionListEntries),
            worktrees: domains.flatMap(\.worktreeListEntries),
            retainedInPlace: retainedInPlace
        )
        return tree.ordered(by: domains.flatMap(\.projectHeaders))
    }

    /// What the session list reads from each domain, in join order.
    public var navigationSources: [NavigationSource] { domains.map(\.navigationSource) }
}

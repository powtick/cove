import Foundation
import Observation

/// Top-level observable coordinator across all configured domains on this iOS / iPadOS device.
@MainActor
@Observable
public final class AppStore {
    public private(set) var domains: [DomainModel] = []
    public private(set) var selectedDomainID: String?
    public var currentDomain: DomainModel? { selectedDomainID.flatMap(domain(id:)) }
    private var lastViewed: [String: ScopedSessionID] = [:]

    /// The split view can return to a draft even when the last session is still the composer target.
    public enum SessionRoute: Equatable {
        case session(ScopedSessionID)
        case newSession
    }
    @ObservationIgnored private var rememberedRoutes: [String: SessionRoute] = [:]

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
        rememberedRoutes[id] = nil
    }

    public func rememberSessionRoute(_ route: SessionRoute) {
        guard let selectedDomainID else { return }
        rememberedRoutes[selectedDomainID] = route
    }

    public func restoreSessionRoute() -> SessionRoute? {
        guard let domain = currentDomain, let route = rememberedRoutes[domain.id] else { return nil }
        if case .session(let id) = route, id.domainID != domain.id || domain.sessions[id.sessionID] == nil {
            rememberedRoutes[domain.id] = nil
            return nil
        }
        return route
    }

    public var scopedDomains: [DomainModel] {
        currentDomain.map { [$0] } ?? []
    }

    /// Settings span all domains. Until the first hello, a cached domain has no module list yet.
    public var notificationDomains: [DomainModel] {
        domains.filter { $0.hello?.modules.contains(.push) != false }
    }

    /// Whether the app currently has multiple configured domains.
    public var isMultiDomain: Bool {
        domains.count > 1
    }

    /// Merges the selected domain's sessions and worktrees (active + archived).
    public func mergedSessionTree(
        retainedInPlace: Set<ScopedSessionID> = []
    ) -> MergedSessionTree {
        let entries = scopedDomains.flatMap(\.sessionListEntries)
        let worktrees = scopedDomains.flatMap(\.worktreeListEntries)
        let tree = SessionTreeBuilder.build(
            sessions: entries,
            worktrees: worktrees,
            filterDomainID: selectedDomainID,
            retainedInPlace: retainedInPlace
        )
        return tree.ordered(by: scopedDomains.flatMap(\.projectHeaders))
    }
}

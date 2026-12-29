import Foundation

/// Where the user is (docs/architecture/push.md “By presence”). The hubs that ask are told when the app comes to the
/// front or leaves it, which of their sessions is on screen, and now and then that the user goes on doing something
/// here. An app left lying open counts as left after a while.
@MainActor
public final class PresenceReporter {
    weak var coordinator: AppCoordinator?
    var now: () -> Date = Date.init
    /// The user's last touch or key here.
    private var touched = Date.distantPast
    /// What each hub heard last.
    private var told: [String: (active: Bool, at: Date)] = [:]
    /// The last reports on their way.
    private(set) var calls: Task<Void, Never>?

    /// The user touched the app or typed.
    public func touch() {
        touched = now()
        refresh()
    }

    /// The app came to the front, which takes a touch, or left it.
    func appChanged() {
        if coordinator?.isAppActive == true { touched = now() }
        report()
    }

    /// Another session is on screen, or a hub is connected again: said at once.
    public func report(to domainID: String? = nil) {
        send(domains.filter { domainID == nil || $0.id == domainID })
    }

    /// Looks now and then whether the user left without a word.
    public func watch() async {
        while !Task.isCancelled {
            let wait =
                domains.map(interval).min() ?? .milliseconds(SharedConstants.defaults.presenceReportIntervalMs ?? 0)
            guard (try? await Task.sleep(for: max(wait, .seconds(1)))) != nil else { return }
            refresh()
        }
    }

    /// Tells the hubs that have it wrong, and those that have not heard for a while of a user who goes on.
    func refresh() {
        send(
            domains.filter { domain in
                guard let told = told[domain.id] else { return true }
                let active = isHere(domain)
                return active != told.active
                    || active && touched > told.at && now() >= told.at + interval(domain) / .seconds(1)
            })
    }

    private var domains: [DomainModel] {
        coordinator?.appStore.domains.filter { $0.isReachable && ($0.hasModule(.push) || $0.hasModule(.inbox)) } ?? []
    }

    private func interval(_ domain: DomainModel) -> Duration {
        .milliseconds(domain.constants.presenceReportIntervalMs ?? 0)
    }

    private func isHere(_ domain: DomainModel) -> Bool {
        guard coordinator?.isAppActive == true else { return false }
        return now() < touched + Double(domain.constants.pushEscalateMs ?? 0) / 1_000
    }

    private func send(_ domains: [DomainModel]) {
        guard let coordinator, !domains.isEmpty else { return }
        let shown = coordinator.appStore.activeSessionID
        let reports = domains.compactMap { domain -> (DomainClient, PresenceReportParams)? in
            guard let client = coordinator.client(for: domain.id) else { return nil }
            let active = isHere(domain)
            told[domain.id] = (active, now())
            let session = active && shown?.domainID == domain.id ? shown?.sessionID : nil
            return (client, .init(active: active, foregroundSession: session.map { .value($0) } ?? .null))
        }
        calls = Task {
            await withTaskGroup(of: Void.self) { group in
                for (client, params) in reports {
                    group.addTask { _ = try? await client.call(CoveOps.presenceReport, params) }
                }
            }
        }
    }
}

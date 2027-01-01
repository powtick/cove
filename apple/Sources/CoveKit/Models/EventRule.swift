import Foundation
import Observation

/// Whether a kind of event goes to the inbox, and from which sources. A press shows at once and locks nothing: the last one
/// counts, and those before it that have not gone yet never do. Refused, it is again what the hub has.
@MainActor @Observable
public final class EventRule {
    /// As the hub has it.
    public private(set) var now: PluginInboxRule?
    /// What was pressed and has no answer yet.
    private var wanted: PluginInboxRule??
    public private(set) var failure: PluginFailure?
    /// The failed press was one of the sources.
    public private(set) var failedOnSources = false

    public var shown: PluginInboxRule? { wanted ?? now }
    let type: String
    private var next: (rule: PluginInboxRule?, sources: Bool)?
    @ObservationIgnored private(set) var sending: Task<Void, Never>?
    private let write: (PluginUpdateParams.Inbox) async throws(PluginFailure) -> Void

    public convenience init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, type: String) {
        self.init(type: type) { (rule) async throws(PluginFailure) in
            // Every change makes a version of the plugin: the next one starts there.
            try await coordinator.setEventInbox(
                plugin, version: domain.plugins.items[plugin]?.version ?? 0, rule: rule, in: domain)
        }
    }

    init(type: String, write: @escaping (PluginUpdateParams.Inbox) async throws(PluginFailure) -> Void) {
        (self.type, self.write) = (type, write)
    }

    /// The rule as it was just read. While something is on its way, that decides.
    public func read(_ rules: [PluginInboxRule]?) {
        guard sending == nil else { return }
        now = rules?.first { $0.type == type }
    }

    public func turn(_ on: Bool) { set(on ? .init(type: type) : nil, sources: false) }
    public func take(_ sources: [PluginAccount]) {
        set(.init(type: type, sources: sources.isEmpty ? nil : sources), sources: true)
    }

    private func set(_ rule: PluginInboxRule?, sources: Bool) {
        failure = nil
        wanted = .some(rule)
        next = (rule, sources)
        if sending == nil { sending = Task { await send() } }
    }

    private func send() async {
        while let (rule, sources) = next {
            next = nil
            do throws(PluginFailure) {
                try await write(.init(type: type, account: rule?.account, sources: rule?.sources, enabled: rule != nil))
                now = rule
            } catch {
                // What was pressed since goes on; else it is told where it was pressed.
                if next == nil { (failure, failedOnSources) = (error, sources) }
            }
        }
        wanted = nil
        sending = nil
    }
}

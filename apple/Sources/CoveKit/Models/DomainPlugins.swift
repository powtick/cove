import AgentBridgeKit
import Foundation
import Observation

/// The plugins of one domain (topic `plugins`), empty while its hub has the module off.
@MainActor
@Observable
public final class DomainPlugins {
    public internal(set) var items: [String: Plugin] = [:]

    /// The libraries added to the domain, as the plugin pages last read them: no topic says when they change. Nil
    /// until then.
    public internal(set) var libraries: [PluginLibrary]?

    /// What is being installed and updated from here. It goes on when its page is left, and shows when that is opened
    /// again.
    var installing: Set<PluginSource> = []
    var upgrading: Set<String> = []

    /// Pictures read so far, by id.
    @ObservationIgnored var icons: [String: Data] = [:]

    /// Keep only the last history while navigating between modules.
    @ObservationIgnored private var history: (plugin: String, type: String, feed: PluginEventFeed)?

    public func history(for plugin: String, type: String, make: () -> PluginEventFeed) -> PluginEventFeed {
        if let history, history.plugin == plugin, history.type == type { return history.feed }
        let feed = make()
        history = (plugin, type, feed)
        return feed
    }

    init() {}

    /// In the order they were installed, as the desktop lists them.
    public var sorted: [Plugin] {
        items.values.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    /// Whether one of them needs a person: signing in again, or a look at why it does not start.
    public var needsAttention: Bool {
        items.values.contains { plugin in
            if let accounts = plugin.accounts, !accounts.isEmpty {
                return accounts.contains { $0.state == .loginExpired || $0.state == .failed }
            }
            return plugin.state == .loginExpired || plugin.state == .failed
        }
    }

    /// The whole list, from a fresh `_cove/plugin/list`.
    public func replace(_ plugins: [Plugin]) {
        if let history, !plugins.contains(where: { $0.id == history.plugin }) { self.history = nil }
        items = Dictionary(plugins.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    /// A plugin as an answer has it; one the topic already moved on from is dropped.
    func accept(_ plugin: Plugin) {
        guard (items[plugin.id]?.version ?? 0) <= plugin.version else { return }
        items[plugin.id] = plugin
    }

    /// The libraries, from a fresh `_cove/plugin/library_list`.
    public func replace(libraries: [PluginLibrary]) {
        self.libraries = libraries
    }

    func apply(upserts: [Plugin]?, removes: [String]?) {
        for plugin in upserts ?? [] { items[plugin.id] = plugin }
        for id in removes ?? [] {
            items.removeValue(forKey: id)
            if history?.plugin == id { history = nil }
        }
    }

    private var events: [String: (version: String, kinds: [PluginEventType])] = [:]
    @ObservationIgnored private var pending: [String: Task<[PluginEventType]?, Never>] = [:]

    public func kinds(_ id: String) -> [PluginEventType]? {
        guard let p = items[id], !p.allDisabled, let read = events[id], read.version == p.installedVersion else {
            return nil
        }
        return read.kinds
    }

    /// A plugin that sends events, and which.
    public struct Sender: Identifiable, Sendable {
        public let plugin: Plugin
        public let kinds: [PluginEventType]
        public var id: String { plugin.id }
    }

    /// The plugins an automation can start on, as far as they are read.
    public var senders: [Sender] {
        sorted.compactMap { plugin in
            guard let kinds = kinds(plugin.id), !kinds.isEmpty else { return nil }
            return Sender(plugin: plugin, kinds: kinds)
        }
    }

    public func loadSenders(in domain: DomainModel, using coordinator: AppCoordinator) async {
        for plugin in sorted { await loadKinds(plugin.id, in: domain, using: coordinator) }
    }

    public func valid(_ event: PluginEventSelection) -> Bool {
        guard let types = kinds(event.plugin), !event.types.isEmpty else { return false }
        return event.types.allSatisfy { name in types.contains { $0.type == name } }
    }

    /// Rows and editors share one read for each installed version.
    public func loadKinds(_ id: String, in domain: DomainModel, using coordinator: AppCoordinator) async {
        guard let plugin = items[id], !plugin.allDisabled, kinds(id) == nil else { return }
        let key = id + ":" + plugin.installedVersion
        if let read = pending[key] {
            _ = await read.value
            return
        }
        let read = Task { try? await coordinator.pluginDetails(id, in: domain).manifest.events }
        pending[key] = read
        if let kinds = await read.value, items[id]?.installedVersion == plugin.installedVersion {
            events[id] = (plugin.installedVersion, kinds)
        }
        pending[key] = nil
    }

    func clear() {
        history = nil
        events.removeAll()
        for read in pending.values { read.cancel() }
        pending.removeAll()
        items.removeAll()
    }
}

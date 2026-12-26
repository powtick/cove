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

    init() {}

    /// In the order they were installed, as the desktop lists them.
    public var sorted: [Plugin] {
        items.values.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    /// Whether one of them needs a person: signing in again, or a look at why it does not start.
    public var needsAttention: Bool {
        items.values.contains { $0.state == .loginExpired || $0.state == .failed }
    }

    /// The whole list, from a fresh `_cove/plugin/list`.
    public func replace(_ plugins: [Plugin]) {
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
        for id in removes ?? [] { items.removeValue(forKey: id) }
    }

    func clear() {
        items.removeAll()
    }
}

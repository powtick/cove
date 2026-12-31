/// The installed account and event kinds selected in an automation.
public struct PluginEventSelection: Hashable, Sendable {
    public var plugin: String
    public var types: [String]
    public var sources: [PluginAccount]

    public init(plugin: String, types: [String], sources: [PluginAccount] = []) {
        self.plugin = plugin
        self.types = types
        self.sources = sources
    }

    public init?(_ trigger: TaskTrigger) {
        guard case .event(let value) = trigger else { return nil }
        self.init(plugin: value.plugin, types: value.types, sources: value.sources ?? [])
    }
    public var trigger: TaskTrigger {
        .event(.init(plugin: plugin, types: types, sources: sources.isEmpty ? nil : sources))
    }

    public static func choices(observed: [PluginAccount], selected: [PluginAccount]) -> [PluginAccount] {
        var seen = Set<String>()
        return (observed + selected).filter { seen.insert($0.id).inserted }
    }
}

extension CoveTask {
    public var event: PluginEventSelection? { triggers.lazy.compactMap(PluginEventSelection.init).first }
}

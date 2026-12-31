/// The installed account and event kinds selected in an automation.
public struct PluginEventSelection: Equatable, Sendable {
    public var plugin: String
    public var types: [String]
    public var sources: [PluginAccount]

    public init(plugin: String, types: [String], sources: [PluginAccount] = []) {
        self.plugin = plugin
        self.types = types
        self.sources = sources
    }

    public init?(_ trigger: TaskTrigger) {
        guard case .unknown(let raw) = trigger, trigger.kind == "event",
            let plugin = raw["plugin"]?.stringValue, let types = raw["types"]?.arrayValue
        else { return nil }
        self.init(plugin: plugin, types: types.compactMap(\.stringValue))
    }

    public static func choices(observed: [PluginAccount], selected: [PluginAccount]) -> [PluginAccount] {
        var seen = Set<String>()
        return (observed + selected).filter { seen.insert($0.id).inserted }
    }
}

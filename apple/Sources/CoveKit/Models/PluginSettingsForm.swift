import AgentBridgeKit
import Foundation
import Observation

/// A plugin's settings while they are changed: the plugin says which there are, Cove draws them and hands them back.
@MainActor
@Observable
public final class PluginSettingsForm {
    public private(set) var fields: [PluginConfigField] = []
    public private(set) var isLoaded = false
    public private(set) var isSaving = false
    public private(set) var failure: PluginFailure?
    /// The choices of a list or a choice, by field: fixed ones from the manifest, or asked of the plugin. None: the
    /// person types.
    private var options: [String: [PluginOption]] = [:]
    private var values: JSONObject = [:]
    private var saved: JSONObject = [:]
    private var version = 0

    @ObservationIgnored private let domain: DomainModel
    @ObservationIgnored private let account: String?
    @ObservationIgnored private let plugin: String
    @ObservationIgnored private weak var coordinator: AppCoordinator?

    public init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, account: String? = nil) {
        self.account = account
        self.coordinator = coordinator
        self.domain = domain
        self.plugin = plugin
    }

    public var hasChanges: Bool { Self.cleaned(values) != Self.cleaned(saved) }

    public var canSave: Bool {
        isLoaded && !isSaving && domain.isReachable
            && fields.allSatisfy { $0.required != true || Self.isSet(values[$0.key]) }
    }

    public func load() async {
        guard let coordinator, !isLoaded else { return }
        do throws(PluginFailure) {
            show(try await coordinator.pluginDetails(plugin, account: account, in: domain))
        } catch {
            failure = error
            return
        }
        for field in fields where field.options == nil && (field.type == .list || field.type == .select) {
            // Not running, or no answer: typing still works.
            let asked = try? await coordinator.pluginOptions(plugin, account: account, key: field.key, in: domain)
            if let asked, !asked.isEmpty { options[field.key] = asked }
        }
    }

    func show(_ details: PluginGetResult) {
        fields = details.manifest.config
        options = Dictionary(uniqueKeysWithValues: fields.compactMap { field in field.options.map { (field.key, $0) } })
        values = details.settings
        saved = details.settings
        version = details.plugin.accounts?.first { $0.id == account }?.version ?? details.plugin.version
        failure = nil
        isLoaded = true
    }

    /// True once they are saved; the plugin starts again with them.
    public func save() async -> Bool {
        guard let coordinator, canSave else { return false }
        isSaving = true
        failure = nil
        defer { isSaving = false }
        do throws(PluginFailure) {
            try await coordinator.updatePlugin(
                plugin, account: account, version: version, settings: Self.cleaned(values), in: domain)
            return true
        } catch {
            failure = error
            return false
        }
    }

    // MARK: Values

    public func text(_ key: String) -> String { values[key]?.stringValue ?? "" }
    public func set(_ key: String, text: String) { values[key] = .string(text) }

    public func isOn(_ key: String) -> Bool { values[key]?.boolValue ?? false }
    public func set(_ key: String, on: Bool) { values[key] = .bool(on) }

    public func list(_ key: String) -> [String] { values[key]?.arrayValue?.compactMap(\.stringValue) ?? [] }

    /// A list without choices is typed a line each. Empty lines are no entries, but stay while it is typed.
    public func set(_ key: String, lines: String) {
        values[key] = .array(lines.split(separator: "\n", omittingEmptySubsequences: false).map { .string(String($0)) })
    }

    public func toggle(_ choice: String, in key: String) {
        let chosen = list(key)
        let now = chosen.contains(choice) ? chosen.filter { $0 != choice } : chosen + [choice]
        values[key] = .array(now.map(JSONValue.string))
    }

    /// What can be chosen. What was chosen and is no longer offered stays, so it can be taken out.
    public func choices(_ key: String) -> [PluginOption] {
        guard let offered = options[key], !offered.isEmpty else { return [] }
        let chosen = values[key]?.stringValue.map { $0.isEmpty ? [] : [$0] } ?? list(key)
        let gone = chosen.filter { one in !offered.contains { $0.value == one } }
        return offered + gone.map { PluginOption(value: $0, label: $0) }
    }

    static func isSet(_ value: JSONValue?) -> Bool {
        switch value {
        case .bool: true
        case .string(let text): !text.isEmpty
        case .array(let items): !entries(items).isEmpty
        default: false
        }
    }

    private static func entries(_ items: [JSONValue]) -> [String] {
        items.compactMap(\.stringValue).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    static func cleaned(_ values: JSONObject) -> JSONObject {
        values.mapValues { value in value.arrayValue.map { .array(entries($0).map(JSONValue.string)) } ?? value }
    }
}

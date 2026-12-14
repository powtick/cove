import Foundation

/// The composer's setting pills, laid out like Codex (`design/components.md` §7“session config pill”): the permission
/// mode next to ＋ on the left, the model and its effort merged into one pill next to send on the right, and any
/// other setting the agent reports after the mode.
public struct ComposerConfig: Hashable, Sendable {
    public let mode: SessionConfigOption?
    public let model: SessionConfigOption?
    public let effort: SessionConfigOption?
    public let others: [SessionConfigOption]
    private let subscriptionLabels: [String: String]

    public init(options: [SessionConfigOption], launchOptions: [SessionConfigOption] = [], canSetConfig: Bool = false) {
        let offered = options.filter { !$0.choices.isEmpty }
        mode = offered.first { $0.category == .mode }
        let reported = options.first { $0.category == .model }
        let launch = launchOptions.first { $0.category == .model && !$0.choices.isEmpty }
        let choices = launch?.choices ?? reported?.choices ?? []
        subscriptionLabels = Dictionary(
            choices.compactMap { $0.label.isEmpty ? nil : ($0.value, $0.label) },
            uniquingKeysWith: { first, _ in first })
        if let launch, reported?.choices.isEmpty != false {
            // The device offers choices, but only the live session can confirm the active model.
            model = SessionConfigOption(
                id: reported?.id ?? launch.id, category: .model, label: launch.label,
                value: reported?.value, choices: launch.choices, settable: reported?.settable ?? canSetConfig)
        } else {
            model = reported
        }
        effort = options.first { $0.category == .effort }
        others = offered.filter { $0.category == .other }
    }

    /// Build the menu's display separately from the parameters passed to session creation.
    public init(launch: [SessionConfigOption], selections: [String: String]) {
        self.init(
            options: launch.map { option in
                return SessionConfigOption(
                    id: option.id, category: option.category, label: option.label,
                    value: selections[option.id] ?? option.value, choices: option.choices,
                    settable: option.settable)
            })
    }

    /// Match the raw agent model, including namespaces.
    public var reportedModel: ModelSelection? {
        guard let name = model?.value, !name.isEmpty else { return nil }
        return ModelSelection(service: nil, model: name, effort: effort?.value?.lowercased())
    }

    /// A subscription label is display-only. Never apply it to the same raw name in another group.
    public func modelName(for pick: ModelSelection) -> String {
        guard pick.service == nil else { return pick.model }
        return subscriptionLabels[pick.model] ?? pick.model
    }

    public func modelLabel(for pick: ModelSelection) -> String {
        [modelName(for: pick), pick.effort].compactMap { $0 }.joined(separator: " ")
    }

    public func modelRow(
        _ item: MenuModel, in group: ModelMenuResult, selection: ModelSelection?
    ) -> (name: String, checked: Bool, checkedEffort: String?) {
        let pick = ModelSelection(service: group.provider, model: item.name, effort: nil)
        let current = selection
        let matches = current?.service == pick.service && current?.model == pick.model
        return (modelName(for: pick), matches, matches ? current?.effort : nil)
    }

    /// The effort choices to offer under a model, by their raw values.
    public var effortValues: [String] {
        guard let effort, effort.settable else { return [] }
        return effort.choices.map { $0.value.lowercased() }
    }

    /// The `set_config` calls one pick in the model menu needs: the model first, then the effort, each only when
    /// it changes.
    func changes(model pickedModel: String, effort pickedEffort: String?, menuEfforts: [String]? = nil)
        -> [(id: String, value: String)]
    {
        var calls: [(id: String, value: String)] = []
        if let model, model.settable, model.value != pickedModel {
            calls.append((model.id, pickedModel))
        }
        if let effort, effort.settable, let pickedEffort, effort.value?.lowercased() != pickedEffort.lowercased() {
            // A different model can offer an effort missing from the current agent configuration.
            let offered = menuEfforts ?? effortValues
            if offered.contains(pickedEffort.lowercased()) {
                let native = effort.choices.first { $0.value.lowercased() == pickedEffort.lowercased() }
                calls.append((effort.id, native?.value ?? pickedEffort))
            }
        }
        return calls
    }
}

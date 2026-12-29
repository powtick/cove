import CoveKit
import SwiftUI

/// The session's setting pills (components §7, Codex's layout): the permission mode and other settings on the
/// left, then a gap, then one pill for the model and its effort (“Opus 5.5 high”, the effort in `text3`, raw).
/// The model menu lists the models; a model with efforts opens them as its submenu, so one pick sets both.
struct ComposerConfigPills<Leading: View, Trailing: View>: View {
    let config: ComposerConfig
    let menu: ModelMenu
    let selection: ModelSelection?
    let launch: Bool
    let waitsForTurn: Bool
    let onSelect: (String, String) -> Void
    let onSelectModel: (ModelSelection) -> Void
    var queue: ComposerQueueButton?

    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    /// “Queue” comes and goes with the draft and must not make the composer higher at the first letter. It has no part in
    /// the choice between one row and two: in one row the model's name gives way to it, in two it ends the first.
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: CoveTheme.Space.tight) {
                left
                Spacer(minLength: CoveTheme.Space.tight)
                right(oneRow: true)
            }
            VStack(spacing: 0) {
                HStack(spacing: CoveTheme.Space.tight) {
                    left
                    Spacer(minLength: 0)
                    queue
                }
                HStack(spacing: CoveTheme.Space.tight) {
                    Spacer(minLength: 0)
                    right(oneRow: false)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var left: some View {
        leading()
        if let mode = config.mode {
            optionMenu(mode, title: String(localized: "Permission Mode"))
        }
        ForEach(config.others) { option in
            optionMenu(option, title: option.label)
        }
    }

    @ViewBuilder private func right(oneRow: Bool) -> some View {
        if !launch || selection != nil {
            modelMenu(oneRow: oneRow)
        }
        if oneRow { queue }
        trailing()
    }

    private func optionMenu(_ option: SessionConfigOption, title: String) -> some View {
        Menu {
            ConfigOptionItems(option: option, waitsForTurn: waitsForTurn, onSelect: onSelect)
        } label: {
            pill(chevron: launch || option.category == .mode) {
                if option.category == .mode {
                    Image(systemName: option.currentChoice?.fullAccess == true ? "shield.slash" : "shield")
                        .foregroundStyle(CoveTheme.Colors.text2)
                } else {
                    Text(option.currentLabel).foregroundStyle(CoveTheme.Colors.text2)
                }
            }
        }
        .disabled(!option.settable)
        .accessibilityLabel(title)
        .accessibilityValue(option.currentLabel)
        .accessibilityIdentifier("session-config-\(option.id)")
    }

    private func modelMenu(oneRow: Bool) -> some View {
        let shown = launch ? selection : selection ?? config.reportedModel
        let name = shown.map(config.modelName) ?? String(localized: "Default")
        return Menu {
            ModelMenuContent(
                menu: menu, config: config, selection: selection, launch: launch,
                waitsForTurn: waitsForTurn, onSelect: onSelectModel)
        } label: {
            pill(chevron: launch) {
                HStack(spacing: CoveTheme.Space.tight) {
                    Text(verbatim: name)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .lineLimit(oneRow ? 1 : nil)
                        .truncationMode(.middle)
                        .fixedSize(horizontal: false, vertical: !oneRow)
                    if let effort = shown?.effort {
                        Text(verbatim: effort).foregroundStyle(CoveTheme.Colors.text3)
                            .fixedSize()
                    }
                }
            }
        }
        .disabled(menu.pickerState(fallback: config) != .ready)
        .accessibilityLabel("Model")
        .accessibilityValue(shown.map(config.modelLabel) ?? name)
        .accessibilityIdentifier("session-config-\(config.model?.id ?? "model")")
    }

    private func pill<Content: View>(chevron: Bool, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(spacing: CoveTheme.Space.tight) {
            content()
            if chevron {
                Image(systemName: "chevron.down")
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
        .font(launch ? CoveTheme.Typography.footnote : CoveTheme.Typography.subheadline)
        .lineLimit(1)
        .padding(.horizontal, launch ? CoveTheme.Space.tight : CoveTheme.Space.s1)
        .padding(.vertical, CoveTheme.Space.tight)
        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
        .contentShape(Rectangle())
    }
}

struct ConfigOptionItems: View {
    let option: SessionConfigOption
    let waitsForTurn: Bool
    let onSelect: (String, String) -> Void

    var body: some View {
        if waitsForTurn {
            Text("Wait for the current turn to finish before changing this setting")
        } else {
            let choice = Binding<String?>(
                get: { option.value },
                set: { if let value = $0 { onSelect(option.id, value) } })
            Picker(option.label, selection: choice) {
                ForEach(option.choices) { Text($0.label).tag(Optional($0.value)) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        }
    }
}

/// Both composer entry points share the same turn and subscription rules.
struct ModelMenuContent: View {
    let menu: ModelMenu
    let config: ComposerConfig
    let selection: ModelSelection?
    let launch: Bool
    let waitsForTurn: Bool
    let onSelect: (ModelSelection) -> Void

    var body: some View {
        if waitsForTurn {
            Text("Wait for the current turn to finish before changing this setting")
        } else {
            ModelMenuItems(
                menu: menu, config: config, selection: selection,
                allowSubscription: launch || selection?.service != nil || config.model?.settable == true,
                onSelect: onSelect)
        }
    }
}

/// Section headers and effort submenus are native menu elements.
struct ModelMenuItems: View {
    let menu: ModelMenu
    let config: ComposerConfig
    let selection: ModelSelection?
    let allowSubscription: Bool
    let onSelect: (ModelSelection) -> Void

    var body: some View {
        let groups = menu.groups(fallback: config)
        ForEach(groups, id: \.provider) { group in
            if groups.count == 1 && group.provider == nil {
                items(group)
            } else {
                Section {
                    items(group)
                } header: {
                    Text(verbatim: group.name ?? String(localized: "Subscription"))
                }
            }
        }
        if menu.failed {
            Button("Retry") { Task { await menu.retry() } }
        }
    }

    private func items(_ group: ModelMenuResult) -> some View {
        ForEach(group.items, id: \.name) { item in
            let row = config.modelRow(item, in: group, selection: selection)
            let enabled = group.provider != nil || allowSubscription
            if item.efforts.isEmpty {
                Button {
                    onSelect(ModelSelection(service: group.provider, model: item.name, effort: nil))
                } label: {
                    checked(row.name, row.checked)
                }
                .disabled(!enabled)
            } else {
                Menu {
                    Picker(
                        row.name,
                        selection: Binding(
                            get: { row.checkedEffort },
                            set: {
                                onSelect(ModelSelection(service: group.provider, model: item.name, effort: $0))
                            })
                    ) {
                        ForEach(item.efforts, id: \.self) { Text(verbatim: $0).tag(Optional($0)) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } label: {
                    checked(row.name, row.checked)
                }
                .disabled(!enabled)
            }
        }
    }

    @ViewBuilder private func checked(_ title: String, _ selected: Bool) -> some View {
        if selected {
            Label(title, systemImage: "checkmark")
        } else {
            Text(verbatim: title)
        }
    }
}

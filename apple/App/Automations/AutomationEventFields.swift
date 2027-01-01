import CoveKit
import SwiftUI

struct AutomationEventTitle: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let event: PluginEventSelection
    var chip = false

    var body: some View {
        let plugin = domain.plugins.items[event.plugin]
        let types = domain.plugins.kinds(event.plugin)
        let missing = plugin == nil || plugin?.allDisabled == true || (types != nil && !domain.plugins.valid(event))
        let names = types?.filter { event.types.contains($0.type) }.map(\.name) ?? event.types
        HStack(spacing: CoveTheme.Space.tight) {
            PluginIconView(
                coordinator: coordinator, domain: domain, icon: plugin?.icon, size: CoveTheme.Size.pluginInline)
            if event.unavailable == true {
                Text("Account removed").foregroundStyle(CoveTheme.Colors.err)
            } else if missing {
                Text("Plugin or event unavailable").foregroundStyle(CoveTheme.Colors.err)
            } else {
                let kinds = names.joined(separator: String(localized: "plugin.comma"))
                let parts = (chip ? [] : [plugin?.name ?? event.plugin]) + [kinds]
                Text(verbatim: parts.joined(separator: " · "))
            }
        }
        .task(id: plugin?.installedVersion) {
            await domain.plugins.loadKinds(event.plugin, in: domain, using: coordinator)
        }
    }
}

/// Which events start it, in one row, and where from.
struct AutomationEventFields: View {
    @Bindable var model: AutomationEditorModel
    let domain: DomainModel
    let coordinator: AppCoordinator
    let selection: PluginEventSelection
    @State private var observed: [PluginAccount] = []

    private var selected: [PluginEventType] {
        (domain.plugins.kinds(selection.plugin) ?? []).filter { selection.types.contains($0.type) }
    }

    var body: some View {
        NavigationLink {
            AutomationEventPage(model: model, domain: domain, coordinator: coordinator)
        } label: {
            LabeledContent("Event") {
                if domain.plugins.valid(selection) {
                    Text(verbatim: selected.map(\.name).joined(separator: String(localized: "plugin.comma")))
                } else if domain.plugins.kinds(selection.plugin) != nil || domain.plugins.items[selection.plugin] == nil
                {
                    Text("Plugin or event unavailable").foregroundStyle(CoveTheme.Colors.err)
                }
            }
        }
        // What was known stays until the next answer.
        .task(id: PluginEventSelection(plugin: selection.plugin, types: selection.types)) {
            var found: [PluginAccount] = []
            for type in selection.types {
                let page = try? await coordinator.eventPage(
                    .init(plugin: selection.plugin, type: type, withSources: true, limit: 1), in: domain)
                found += page?.sources ?? []
            }
            if !Task.isCancelled { observed = found }
        }
        let accounts = domain.plugins.items[selection.plugin]?.availableAccounts ?? []
        if accounts.count > 1 || selection.account != nil || selection.unavailable == true {
            PluginAccountMenu(accounts: accounts, value: selection.account, unavailable: selection.unavailable == true)
            { id in
                var next = PluginEventSelection(plugin: selection.plugin, types: selection.types)
                next.account = id
                model.event = next
            }
        }
        if selection.unavailable != true {
            EventSourceMenu(
                name: selected.first?.sourceName,
                accounts: accounts.filter { selection.account == nil || $0.id == selection.account },
                observed: observed.filter { selection.account == nil || $0.account == selection.account },
                selected: selection.sources
            ) { model.event?.sources = $0 }
        }
    }
}

/// The plugins that send events, a section each, and which. Several of one plugin can be picked; one of another takes
/// their place.
private struct AutomationEventPage: View {
    let model: AutomationEditorModel
    let domain: DomainModel
    let coordinator: AppCoordinator

    var body: some View {
        List {
            ForEach(domain.plugins.senders) { sender in
                Section {
                    ForEach(sender.kinds, id: \.type) { kind in row(kind, of: sender) }
                } header: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        PluginIconView(
                            coordinator: coordinator, domain: domain, icon: sender.plugin.icon,
                            size: CoveTheme.Size.pluginInline)
                        Text(
                            verbatim: [
                                sender.plugin.name, sender.plugin.accounts == nil ? sender.plugin.account?.name : nil,
                            ].compactMap(\.self)
                                .joined(separator: " · "))
                    }
                }
            }
        }
        .navigationTitle("Event")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ kind: PluginEventType, of sender: DomainPlugins.Sender) -> some View {
        let checked = model.event?.plugin == sender.id && model.event?.types.contains(kind.type) == true
        return Button {
            model.pick(kind, of: sender)
        } label: {
            HStack {
                Text(verbatim: kind.name).foregroundStyle(CoveTheme.Colors.text)
                Spacer(minLength: 0)
                if checked { Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.accent) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .accessibilityAddTraits(checked ? .isSelected : [])
    }
}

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
        let missing = plugin == nil || plugin?.state == .disabled || (types != nil && !domain.plugins.valid(event))
        let names = types?.filter { event.types.contains($0.type) }.map(\.name) ?? event.types
        HStack(spacing: CoveTheme.Space.tight) {
            PluginIconView(
                coordinator: coordinator, domain: domain, icon: plugin?.icon, size: CoveTheme.Size.pluginInline)
            if missing {
                Text("Plugin or event unavailable").foregroundStyle(CoveTheme.Colors.err)
            } else {
                let parts = (chip ? [] : [plugin?.name ?? event.plugin]) + names
                Text(verbatim: parts.joined(separator: " · "))
            }
        }
        .task(id: plugin?.installedVersion) {
            await domain.plugins.loadKinds(event.plugin, in: domain, using: coordinator)
        }
    }
}

struct AutomationEventFields: View {
    @Bindable var model: AutomationEditorModel
    let domain: DomainModel
    let coordinator: AppCoordinator
    let selection: PluginEventSelection
    @State private var observed: [PluginAccount] = []

    private var plugins: [Plugin] {
        domain.plugins.sorted.filter { $0.state != .disabled && domain.plugins.kinds($0.id)?.isEmpty != true }
    }
    private var selected: [PluginEventType] {
        (domain.plugins.kinds(selection.plugin) ?? []).filter { selection.types.contains($0.type) }
    }

    var body: some View {
        Menu {
            ForEach(plugins, id: \.id) { plugin in
                Button {
                    choose(plugin.id)
                } label: {
                    let title = [plugin.name, plugin.account?.name].compactMap { $0 }.joined(separator: " · ")
                    if plugin.id == selection.plugin {
                        Label(title, systemImage: "checkmark")
                    } else {
                        Text(verbatim: title)
                    }
                }
            }
        } label: {
            LabeledContent("Plugin") {
                if let p = plugins.first(where: { $0.id == selection.plugin }) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        PluginIconView(
                            coordinator: coordinator, domain: domain, icon: p.icon, size: CoveTheme.Size.pluginInline)
                        Text(verbatim: p.name)
                    }
                } else {
                    Text("Plugin or event unavailable").foregroundStyle(CoveTheme.Colors.err)
                }
            }
        }
        .task(id: domain.plugins.sorted.map(\.version)) {
            for p in plugins {
                await domain.plugins.loadKinds(p.id, in: domain, using: coordinator)
                if !Task.isCancelled, model.event?.plugin == "", domain.plugins.kinds(p.id)?.isEmpty == false {
                    choose(p.id)
                }
            }
        }
        Menu {
            ForEach(domain.plugins.kinds(selection.plugin) ?? [], id: \.type) { kind in
                let checked = selection.types.contains(kind.type)
                Button {
                    var filter = selection
                    if checked { filter.types.removeAll { $0 == kind.type } } else { filter.types.append(kind.type) }
                    model.event = filter
                    suggest()
                } label: {
                    if checked { Label(kind.name, systemImage: "checkmark") } else { Text(verbatim: kind.name) }
                }.disabled(checked && selection.types.count == 1)
            }
        } label: {
            LabeledContent("Event") {
                if domain.plugins.valid(selection) {
                    Text(verbatim: selected.map(\.name).joined(separator: " · "))
                } else {
                    Text("Plugin or event unavailable").foregroundStyle(CoveTheme.Colors.err)
                }
            }
        }
        .task(id: PluginEventSelection(plugin: selection.plugin, types: selection.types)) {
            observed = []
            for type in selection.types {
                let page = try? await coordinator.eventPage(
                    .init(plugin: selection.plugin, type: type, withSources: true, limit: 1), in: domain)
                if !Task.isCancelled { observed += page?.sources ?? [] }
            }
        }
        EventSourceMenu(name: selected.first?.sourceName, observed: observed, selected: selection.sources) {
            model.event?.sources = $0
        }
    }

    private func choose(_ id: String) {
        guard let first = domain.plugins.kinds(id)?.first else { return }
        model.event = .init(plugin: id, types: [first.type])
        suggest()
    }
    private func suggest() {
        guard model.original == nil, model.box.draftText.isEmpty, let picked = model.event else { return }
        model.box.draftText =
            domain.plugins.kinds(picked.plugin)?.first(where: { picked.types.contains($0.type) })?.prompt ?? ""
    }
}

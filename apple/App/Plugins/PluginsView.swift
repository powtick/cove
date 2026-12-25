import CoveKit
import SwiftUI

/// The installed plugins of the shown domains (`design/modules.md` §6). Installing and settings are the desktop's.
struct PluginsView: View {
    let coordinator: AppCoordinator

    private var domains: [DomainModel] { coordinator.appStore.shownDomains.filter { $0.hasModule(.plugins) } }

    var body: some View {
        let domains = domains
        List {
            ForEach(domains) { domain in
                Section {
                    ForEach(domain.plugins.sorted, id: \.id) { plugin in
                        NavigationLink {
                            PluginDetailView(coordinator: coordinator, domain: domain, pluginID: plugin.id)
                        } label: {
                            PluginRow(coordinator: coordinator, domain: domain, plugin: plugin)
                        }
                    }
                    if domain.plugins.items.isEmpty {
                        Text("No plugins yet").foregroundStyle(CoveTheme.Colors.text3)
                    }
                } header: {
                    if domains.count > 1 { Text(verbatim: domain.record.name).textCase(nil) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.win)
        .navigationTitle("Plugins")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Picture, name and account; a plugin that can't work says why in the account's place.
private struct PluginRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let plugin: Plugin

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1Half) {
            PluginIconView(
                coordinator: coordinator, domain: domain, icon: plugin.icon, size: CoveTheme.Size.markLarge)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: plugin.name)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                TimelineView(.everyMinute) { context in
                    if let trouble = plugin.trouble(now: context.date) {
                        Text(verbatim: trouble.sentence).foregroundStyle(trouble.color)
                    } else if let account = plugin.account {
                        Text(verbatim: account.name).foregroundStyle(CoveTheme.Colors.text2)
                    }
                }
                .font(CoveTheme.Typography.footnote)
            }
        }
        .frame(minHeight: CoveTheme.Size.row)
        .opacity(plugin.state == .disabled ? CoveTheme.Opacity.idle : 1)
        .accessibilityElement(children: .combine)
    }
}

import CoveKit
import SwiftUI

/// The plugins of the shown domains (`design/modules.md` §6): each domain's installed ones, then what its libraries
/// still offer.
struct PluginsView: View {
    let coordinator: AppCoordinator
    let onOpen: (AppRoute) -> Void

    @State private var adding: DomainModel?
    /// What could not be read or changed, by domain or library.
    @State private var failures: [String: PluginFailure] = [:]
    /// Libraries being read again or removed.
    @State private var changing: Set<String> = []

    private var domains: [DomainModel] { coordinator.appStore.shownDomains.filter { $0.hasModule(.plugins) } }

    var body: some View {
        let domains = domains
        // With one domain on the page, Add stands with the page's name.
        let only = domains.count == 1 ? domains.first : nil
        List {
            ForEach(domains) { domain in
                let offered = domain.plugins.offered
                let shows = !domain.plugins.items.isEmpty || offered.isEmpty || failures[domain.id] != nil
                if only == nil || shows {
                    Section {
                        installed(domain, nothingElse: offered.isEmpty)
                    } header: {
                        if only == nil { header(domain) }
                    }
                }
                ForEach(offered, id: \.library.id) { library, plugins in
                    Section {
                        if let failure = failures[library.id] { line(failure) }
                        ForEach(plugins, id: \.offer.path) { offered in
                            NavigationLink(
                                value: AppRoute.pluginOffer(ScopedOfferID(domainID: domain.id, offered: offered))
                            ) {
                                OfferRow(coordinator: coordinator, domain: domain, offer: offered.offer)
                            }
                        }
                    } header: {
                        libraryHeader(library, in: domain)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Plugins")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let only { ToolbarItem(placement: .primaryAction) { add(only) } }
        }
        .sheet(item: $adding) { domain in
            PluginRepositorySheet(coordinator: coordinator, domain: domain) { library in
                // One plugin opens its page; a library is one more section here.
                if library.single, let offer = library.offers.first {
                    let offered = OfferedPlugin(library: library, offer: offer)
                    onOpen(.pluginOffer(ScopedOfferID(domainID: domain.id, offered: offered)))
                }
            }
        }
        .task(id: domains.filter(\.isReachable).map(\.id)) {
            await withTaskGroup { group in
                for domain in domains where domain.isReachable { group.addTask { await read(domain) } }
            }
        }
    }

    private func read(_ domain: DomainModel) async {
        do throws(PluginFailure) {
            try await coordinator.readPluginLibraries(in: domain)
            failures[domain.id] = nil
        } catch {
            // No connection is told in one place, and not here.
            failures[domain.id] = error.reason == .hubUnreachable ? nil : error
        }
    }

    private func line(_ failure: PluginFailure) -> some View {
        FailureLine(
            sentence: failure.sentence(String(localized: "Couldn't update the library")), details: failure.details)
    }

    @ViewBuilder private func installed(_ domain: DomainModel, nothingElse: Bool) -> some View {
        if let failure = failures[domain.id] { line(failure) }
        ForEach(domain.plugins.sorted, id: \.id) { plugin in
            NavigationLink(value: AppRoute.plugin(ScopedPluginID(domainID: domain.id, pluginID: plugin.id))) {
                PluginRow(coordinator: coordinator, domain: domain, plugin: plugin)
            }.accessibilityIdentifier("plugin-installed-" + plugin.id)
        }
        if domain.plugins.items.isEmpty, nothingElse {
            Button("Add Plugin", systemImage: "plus") { adding = domain }
                .buttonStyle(.coveLabelRow)
                .foregroundStyle(CoveTheme.Colors.text)
                .disabled(!domain.isReachable)
        }
    }

    private func header(_ domain: DomainModel) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: domain.record.name).lineLimit(1)
            Spacer()
            add(domain)
        }
        .textCase(nil)
    }

    private func add(_ domain: DomainModel) -> some View {
        Button {
            adding = domain
        } label: {
            Image(systemName: "plus").coveIconFrame(CoveTheme.Size.hit)
        }
        .buttonStyle(.coveCircle)
        .disabled(!domain.isReachable)
        .accessibilityLabel("Add Plugin")
    }

    private func libraryHeader(_ library: PluginLibrary, in domain: DomainModel) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: library.name).lineLimit(1)
            Spacer()
            Menu {
                Button("Check for Updates", systemImage: "arrow.clockwise") {
                    change(library) { () async throws(PluginFailure) in
                        try await coordinator.refreshPluginLibrary(library.id, in: domain)
                    }
                }
                .disabled(!domain.isReachable)
                if let url = URL(string: library.url) {
                    Link(destination: url) { Label("Open Repository", systemImage: "arrow.up.right.square") }
                }
                Divider()
                Button("Remove Library", systemImage: "trash", role: .destructive) {
                    change(library) { () async throws(PluginFailure) in
                        try await coordinator.removePluginLibrary(library.id, in: domain)
                    }
                }
                .disabled(!domain.isReachable)
            } label: {
                Image(systemName: "ellipsis").coveIconFrame(CoveTheme.Size.hit)
            }
            .disabled(changing.contains(library.id))
            .accessibilityLabel("More")
        }
        .textCase(nil)
    }

    private func change(_ library: PluginLibrary, _ work: @escaping () async throws(PluginFailure) -> Void) {
        failures[library.id] = nil
        changing.insert(library.id)
        Task {
            defer { changing.remove(library.id) }
            do throws(PluginFailure) { try await work() } catch { failures[library.id] = error }
        }
    }
}

/// Picture, name and account; a plugin that can't work says why in the account's place.
private struct PluginRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let plugin: Plugin

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let updates = domain.plugins.update(for: plugin) != nil
        // Beside the largest type it would leave the name no room.
        let below = typeSize.isAccessibilitySize
        HStack(spacing: CoveTheme.Space.s1Half) {
            PluginIconView(
                coordinator: coordinator, domain: domain, icon: plugin.icon, size: CoveTheme.Size.pluginRow)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: plugin.name)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                TimelineView(.everyMinute) { context in
                    if let accounts = plugin.accounts, !accounts.isEmpty {
                        AccountSummary(accounts: accounts)
                    } else if let trouble = plugin.installationTrouble(now: context.date) {
                        Text(verbatim: trouble.sentence).foregroundStyle(trouble.color)
                    } else if let account = plugin.account {
                        Text(verbatim: account.name).foregroundStyle(CoveTheme.Colors.text2)
                    }
                }
                .font(CoveTheme.Typography.footnote)
                if updates, below { update }
            }
            if updates, !below {
                Spacer(minLength: 0)
                update
            }
        }
        .frame(minHeight: CoveTheme.Size.row)
        .opacity(plugin.allDisabled ? CoveTheme.Opacity.idle : 1)
        .accessibilityElement(children: .combine)
    }

    private var update: some View {
        Text("Update")
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
            .fixedSize()
    }
}

/// A plugin that isn't installed: picture, name and what it is for.
private struct OfferRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let offer: PluginOffer

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1Half) {
            PluginIconView(coordinator: coordinator, domain: domain, icon: offer.icon, size: CoveTheme.Size.pluginRow)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: offer.manifest.name)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                Text(verbatim: offer.manifest.description)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            }
        }
        .frame(minHeight: CoveTheme.Size.row)
        .accessibilityElement(children: .combine)
    }
}

import CoveKit
import SwiftUI

/// A plugin before it is installed: what it is for, what it may do, and Install. With one like it installed already,
/// this is another account or that one's update.
struct PluginOfferPage: View {
    let coordinator: AppCoordinator
    let id: ScopedOfferID
    let overTabBar: Bool
    /// The installed plugin takes this page's place. `new`: not an update, so what it still needs follows.
    let onInstalled: (_ plugin: ScopedPluginID, _ new: Bool) -> Void

    @Environment(\.dismiss) private var dismiss
    /// Asking what an update adds.
    @State private var asking = false
    @State private var failure: String?
    @State private var details = ""
    @State private var sheet: PluginSheetKind?

    private var domain: DomainModel? { coordinator.appStore.domain(id: id.domainID) }
    private var offered: OfferedPlugin? { domain?.plugins.offered(id) }

    var body: some View {
        List {
            if let domain, let offered {
                let manifest = offered.offer.manifest
                Section {
                    PluginHead(
                        coordinator: coordinator, domain: domain, icon: offered.offer.icon, name: manifest.name,
                        line: several ? String(localized: "Install in \(domain.record.name)") : nil)
                    Text(verbatim: manifest.description)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                actions(offered, in: domain)
                if let failure { Section { FailureLine(sentence: failure, details: details) } }
                names("Events", manifest.events.map(\.name))
                names("Tools", manifest.tools.map(\.title))
                Section("Permissions") {
                    Group {
                        if !manifest.hosts.isEmpty {
                            Text("Connects to \(manifest.hosts.joined(separator: String(localized: "plugin.comma")))")
                        }
                        Text("Runs on the hub and can read and write the hub's files, including saved keys")
                        if !manifest.tools.isEmpty { Text("Every agent in this domain can use its tools") }
                    }
                    .foregroundStyle(CoveTheme.Colors.text)
                    .fixedSize(horizontal: false, vertical: true)
                }
                PluginInformation(version: manifest.version, library: offered.library)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(offered?.offer.manifest.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .fadesUnderTabBar(overTabBar, ground: Color(uiColor: .systemGroupedBackground))
        .modifier(PluginSheets(coordinator: coordinator, domain: domain, sheet: $sheet, onOpen: onInstalled))
        .onChange(of: offered == nil) { _, gone in
            if gone { dismiss() }
        }
    }

    private var several: Bool { coordinator.appStore.shownDomains.filter { $0.hasModule(.plugins) }.count > 1 }

    @ViewBuilder private func names(_ title: LocalizedStringKey, _ names: [String]) -> some View {
        if !names.isEmpty {
            Section(title) {
                ForEach(names, id: \.self) { Text(verbatim: $0).foregroundStyle(CoveTheme.Colors.text) }
            }
        }
    }

    private func actions(_ offered: OfferedPlugin, in domain: DomainModel) -> some View {
        let same = domain.plugins.sorted.filter { $0.kind == offered.offer.manifest.id }
        let only = same.count == 1 ? same.first : nil
        let updating = asking || only.map { domain.plugins.isUpgrading($0.id) } == true
        return Section {
            if domain.plugins.isInstalling(offered) {
                WideButton(title: "Installing", prominent: true) {}.disabled(true)
            } else if same.isEmpty {
                WideButton(title: "Install", prominent: true) { install(offered, in: domain) }
            } else {
                WideButton(title: "Add Account", prominent: true) { sheet = .account(offered) }
                    .disabled(updating)
                if let only {
                    WideButton(title: updating ? "Updating" : "Update Installed", prominent: false) {
                        update(only, to: offered, in: domain)
                    }
                    .disabled(updating)
                }
            }
        }
        .wideButtons()
        .disabled(!domain.isReachable)
    }

    private func install(_ offered: OfferedPlugin, in domain: DomainModel) {
        run(String(localized: "Couldn't install it")) { () async throws(PluginFailure) in
            open(try await coordinator.installPlugin(offered, in: domain).id, new: true)
        }
    }

    private func update(_ plugin: Plugin, to offered: OfferedPlugin, in domain: DomainModel) {
        asking = true
        run(String(localized: "Couldn't update it")) { () async throws(PluginFailure) in
            defer { asking = false }
            if let added = try await coordinator.startUpgrade(of: plugin.id, to: offered, in: domain) {
                sheet = .update(plugin, offered, added)
            } else {
                open(plugin.id, new: false)
            }
        }
    }

    private func open(_ plugin: String, new: Bool) {
        onInstalled(ScopedPluginID(domainID: id.domainID, pluginID: plugin), new)
    }

    private func run(_ fallback: String, _ work: @escaping () async throws(PluginFailure) -> Void) {
        failure = nil
        Task {
            do throws(PluginFailure) {
                try await work()
            } catch {
                failure = error.sentence(fallback)
                details = error.details
            }
        }
    }
}

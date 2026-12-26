import CoveKit
import SwiftUI

/// A plugin before it is installed: what it is for, what it may do, and Install. With one like it installed already,
/// this is another account or that one's update.
struct PluginOfferPage: View {
    let coordinator: AppCoordinator
    let id: ScopedOfferID
    let overTabBar: Bool
    /// The installed plugin takes this page's place.
    let onInstalled: (ScopedPluginID) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var doing: Doing?
    @State private var failure: String?
    @State private var details = ""
    @State private var sheet: PluginSheetKind?

    private enum Doing { case installing, updating }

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
                    if !manifest.hosts.isEmpty {
                        Text("Connects to \(manifest.hosts.joined(separator: String(localized: "plugin.comma")))")
                    }
                    Text("Runs on the hub and can read and write the hub's files, including saved keys")
                    if !manifest.tools.isEmpty { Text("Every agent in this domain can use its tools") }
                }
                .fixedSize(horizontal: false, vertical: true)
                PluginInformation(version: manifest.version, library: offered.library)
            }
        }
        .foregroundStyle(CoveTheme.Colors.text)
        .listStyle(.insetGrouped)
        .navigationTitle(offered?.offer.manifest.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .fadesUnderTabBar(overTabBar, ground: Color(uiColor: .systemGroupedBackground))
        .modifier(PluginSheets(coordinator: coordinator, domain: domain, sheet: $sheet, onOpen: onInstalled))
        .onChange(of: offered == nil) { _, gone in
            if gone { dismiss() }
        }
    }

    private var several: Bool { coordinator.appStore.domains.filter { $0.hasModule(.plugins) }.count > 1 }

    @ViewBuilder private func names(_ title: LocalizedStringKey, _ names: [String]) -> some View {
        if !names.isEmpty {
            Section(title) { ForEach(names, id: \.self) { Text(verbatim: $0) } }
        }
    }

    private func actions(_ offered: OfferedPlugin, in domain: DomainModel) -> some View {
        let same = domain.plugins.sorted.filter { $0.kind == offered.offer.manifest.id }
        return Section {
            if doing == .installing {
                WideButton(title: "Installing", prominent: true) {}.disabled(true)
            } else if same.isEmpty {
                WideButton(title: "Install", prominent: true) { install(offered, in: domain) }
            } else {
                WideButton(title: "Add Account", prominent: true) { sheet = .account(offered) }
                    .disabled(doing != nil)
                if let only = same.first, same.count == 1 {
                    WideButton(title: doing == .updating ? "Updating" : "Update Installed", prominent: false) {
                        update(only, to: offered, in: domain)
                    }
                    .disabled(doing != nil)
                }
            }
        }
        .wideButtons()
        .disabled(!domain.isReachable)
    }

    private func install(_ offered: OfferedPlugin, in domain: DomainModel) {
        run(.installing, String(localized: "Couldn't install it")) { () async throws(PluginFailure) in
            open(try await coordinator.installPlugin(offered, in: domain).id)
        }
    }

    private func update(_ plugin: Plugin, to offered: OfferedPlugin, in domain: DomainModel) {
        run(.updating, String(localized: "Couldn't update it")) { () async throws(PluginFailure) in
            if let added = try await coordinator.startUpgrade(of: plugin.id, to: offered, in: domain) {
                sheet = .update(plugin, offered, added)
            } else {
                open(plugin.id)
            }
        }
    }

    private func open(_ plugin: String) {
        onInstalled(ScopedPluginID(domainID: id.domainID, pluginID: plugin))
    }

    private func run(_ what: Doing, _ fallback: String, _ work: @escaping () async throws(PluginFailure) -> Void) {
        doing = what
        failure = nil
        Task {
            defer { doing = nil }
            do throws(PluginFailure) {
                try await work()
            } catch {
                failure = error.sentence(fallback)
                details = error.details
            }
        }
    }
}

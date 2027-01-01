import CoveKit
import SwiftUI

/// One plugin: its account, what stops it with the way out, its settings, the kinds of events it receives and where it
/// comes from. “…” holds what is done to it as a whole.
struct PluginDetailView: View {
    let coordinator: AppCoordinator
    let id: ScopedPluginID
    /// A distinct installation selected after a name conflict.
    let onInstalled: (_ plugin: ScopedPluginID, _ new: Bool) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var tools: [PluginTool] = []
    @State private var owner: String?
    @State private var adding = false
    @State private var existing = Set<String>()
    @State private var removingAccount: Plugin.Account?
    @State private var types: [PluginEventType] = []
    @State private var failure: String?
    @State private var details = ""
    @State private var busy = false
    @State private var signingIn = false
    @State private var sheet: PluginSheetKind?
    @State private var removing = false
    @State private var hasData = false
    /// Signing in and the required settings follow by themselves, until the person leaves one of them.
    @State private var settingUp: Bool

    init(
        coordinator: AppCoordinator, id: ScopedPluginID, setsUp: Bool,
        onInstalled: @escaping (_ plugin: ScopedPluginID, _ new: Bool) -> Void
    ) {
        self.coordinator = coordinator
        self.id = id
        self.onInstalled = onInstalled
        _settingUp = State(initialValue: setsUp)
    }

    private var domain: DomainModel? { coordinator.appStore.domain(id: id.domainID) }
    private var plugin: Plugin? { domain?.plugins.items[id.pluginID] }

    var body: some View {
        List {
            if let domain, let plugin {
                Section {
                    PluginHead(
                        coordinator: coordinator, domain: domain, icon: plugin.icon, name: plugin.name,
                        line: plugin.accounts == nil ? plugin.account?.name : nil)
                    // Asked outside too: a timeline with nothing in it would still take a row.
                    if let status = plugin.installationTrouble(now: .now), plugin.accounts == nil || status == .failed {
                        TimelineView(.everyMinute) { context in
                            if let trouble = plugin.installationTrouble(now: context.date) {
                                state(trouble, of: plugin)
                            }
                        }
                    }
                }
                actions(plugin, in: domain)
                if let failure { Section { FailureLine(sentence: failure, details: details) } }
                if let accounts = plugin.accounts {
                    Section("Accounts") {
                        ForEach(accounts, id: \.slot) { member in
                            PluginAccountRow(root: plugin, member: member) { action in
                                handle(action, plugin: plugin.showing(member), member: member)
                            }
                        }
                        Button("Add Account", systemImage: "plus") {
                            owner = nil
                            existing = Set(accounts.map(\.id))
                            adding = true
                            signingIn = true
                        }
                        .buttonStyle(.coveLabelRow)
                        .accessibilityIdentifier("plugin-add-account")
                    }.disabled(busy || !domain.isReachable)
                } else if plugin.hasSettings, plugin.state != .needsSettings {
                    Section {
                        Button("Settings", systemImage: "gearshape") { sheet = .settings(plugin) }
                            .buttonStyle(.coveLabelRow)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .disabled(!domain.isReachable)
                    }
                }
                if !types.isEmpty {
                    Section("Events") {
                        ForEach(types, id: \.type) { type in
                            NavigationLink(type.name) {
                                PluginEventsView(
                                    coordinator: coordinator, domain: domain, plugin: plugin.id, type: type)
                            }.accessibilityIdentifier("plugin-event-" + type.type)
                        }
                    }
                }
                if !tools.isEmpty {
                    Section("Tools") {
                        ForEach(tools, id: \.name) { tool in
                            NavigationLink {
                                PluginTrial(coordinator: coordinator, domain: domain, id: plugin.id, tool: tool)
                            } label: {
                                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                                    Text(verbatim: tool.title)
                                    Text(verbatim: plugin.key + "__" + tool.name).font(
                                        CoveTheme.Typography.footnote.monospaced()
                                    ).foregroundStyle(CoveTheme.Colors.text2)
                                }
                            }.accessibilityIdentifier("plugin-tool-" + tool.name)
                        }
                    }
                }
                Section {
                    NavigationLink("Log") { PluginLogPage(coordinator: coordinator, domain: domain, id: plugin.id) }
                        .accessibilityIdentifier("plugin-log")
                }
                PluginInformation(
                    version: plugin.installedVersion,
                    library: domain.plugins.libraries?.first { $0.id == plugin.library })
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(plugin?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let domain, let plugin {
                ToolbarItem(placement: .primaryAction) { menu(plugin, in: domain).disabled(!domain.isReachable) }
            }
        }
        .navigationDestination(isPresented: $signingIn) {
            if let domain {
                PluginSignInPage(
                    coordinator: coordinator, domain: domain, pluginID: id.pluginID, account: owner, adding: adding)
            }
        }
        .modifier(PluginSheets(coordinator: coordinator, domain: domain, sheet: $sheet, onOpen: opened))
        .alert("Remove “\(plugin?.name ?? "")”?", isPresented: $removing) {
            Button("Remove", role: .destructive) { remove(withData: false) }
            if hasData {
                Button("Remove with Data", role: .destructive) { remove(withData: true) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if hasData {
                Text("Its sign-in, settings and received events are deleted too. The data it saved stays.")
            } else {
                Text("Its sign-in, settings and received events are deleted too")
            }
        }
        .alert(
            "Sign out and remove \(removingAccount?.name ?? "")?",
            isPresented: Binding(get: { removingAccount != nil }, set: { if !$0 { removingAccount = nil } }),
            presenting: removingAccount
        ) { member in
            Button("Sign out and remove", role: .destructive) { remove(member, withData: false) }
            if hasData { Button("Remove with Data", role: .destructive) { remove(member, withData: true) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            if hasData { Text("plugin.removeAccountKeep") } else { Text("plugin.removeAccountBody") }
        }
        .onChange(of: plugin == nil) { _, gone in
            // Removed, here or on another client.
            if gone { dismiss() }
        }
        .onChange(of: plugin?.state, initial: true) { goOn() }
        .onChange(of: signingIn) { _, still in
            guard !still else { return }
            if adding || owner != nil {
                let member = plugin?.accounts?.first { adding ? !existing.contains($0.id) : $0.id == owner }
                if let member, member.state == .needsSettings, let plugin { sheet = .settings(plugin.showing(member)) }
                adding = false
                owner = nil
                settingUp = false
                return
            }
            // Left without signing in: it stays for later.
            if plugin?.trouble(now: .now)?.remedy == .signIn { settingUp = false }
            goOn()
        }
        .task(id: Reading(version: plugin?.installedVersion, reachable: domain?.isReachable == true)) {
            guard let domain, domain.isReachable, plugin != nil else { return }
            #if DEBUG
                if !coordinator.inbox.sampleCards.isEmpty && coordinator.inbox.sampleEvents == nil { return }
            #endif
            do throws(PluginFailure) {
                let manifest = try await coordinator.pluginDetails(id.pluginID, in: domain).manifest
                types = manifest.events
                tools = manifest.tools
            } catch {
                show(error, String(localized: "Couldn't load the plugin"))
            }
        }
    }

    private struct Reading: Hashable {
        let version: String?
        let reachable: Bool
    }

    /// The next thing a plugin just installed needs from the person.
    private func goOn() {
        guard settingUp, !signingIn, sheet == nil, let plugin else { return }
        switch plugin.trouble(now: .now)?.remedy {
        case .signIn: signingIn = true
        case .settings:
            settingUp = false
            sheet = .settings(plugin)
        default: if plugin.state == .running { settingUp = false }
        }
    }

    /// An update ends on this page.
    private func opened(_ other: ScopedPluginID, _ new: Bool) {
        if other != id { onInstalled(other, new) }
    }

    private func state(_ trouble: PluginTrouble, of plugin: Plugin) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: trouble.sentence).foregroundStyle(trouble.color)
            if trouble == .failed, let why = plugin.problem {
                Text(verbatim: why)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .textSelection(.enabled)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func actions(_ plugin: Plugin, in domain: DomainModel) -> some View {
        let status = plugin.installationTrouble(now: .now)
        let remedy = plugin.accounts == nil || status == .failed ? status?.remedy : nil
        let offered = domain.plugins.update(for: plugin)
        let updating = domain.plugins.isUpgrading(plugin.id)
        if remedy != nil || offered != nil {
            Section {
                if let remedy { button(for: remedy, plugin) }
                if let offered {
                    let version = offered.offer.manifest.version
                    WideButton(
                        title: updating ? "Updating" : "Update to \(version)", prominent: remedy == nil
                    ) { update(plugin, to: offered) }
                }
            }
            .wideButtons()
            .disabled(!domain.isReachable || busy || updating)
        }
    }

    @ViewBuilder private func button(for remedy: PluginTrouble.Remedy, _ plugin: Plugin) -> some View {
        switch remedy {
        case .signIn:
            WideButton(title: plugin.state == .loginExpired ? "Sign In Again" : "Sign In", prominent: true) {
                settingUp = true
                signingIn = true
            }
        case .settings: WideButton(title: "Settings", prominent: true) { sheet = .settings(plugin) }
        case .restart:
            WideButton(title: "Restart", prominent: true, action: restart).accessibilityIdentifier("plugin-restart")
        case .turnOn: WideButton(title: "Turn On", prominent: true) { turn(plugin, on: true) }
        }
    }

    private func menu(_ plugin: Plugin, in domain: DomainModel) -> some View {
        Menu {
            let off = plugin.state == .disabled
            if plugin.accounts == nil {
                if !off { Button("Restart", systemImage: "arrow.clockwise", action: restart) }
                Divider()
                Button(off ? "Turn On" : "Turn Off", systemImage: "power") { turn(plugin, on: off) }
                if plugin.account != nil {
                    Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") {
                        run { domain throws(PluginFailure) in
                            try await coordinator.signOutOfPlugin(plugin.id, in: domain)
                        }
                    }
                }
            }
            Button("Remove", systemImage: "trash", role: .destructive, action: askToRemove)
        } label: {
            Image(systemName: "ellipsis")
        }
        .disabled(busy || domain.plugins.isUpgrading(plugin.id))
        .accessibilityLabel("More")
    }

    /// Asked with what the plugin has saved by now. Without an answer it asks all the same: that data stays anyway.
    private func askToRemove() {
        run { domain in
            hasData = (try? await coordinator.pluginDetails(id.pluginID, in: domain))?.hasData == true
            removing = true
        }
    }

    private func remove(withData: Bool) {
        run { domain throws(PluginFailure) in
            try await coordinator.removePlugin(id.pluginID, withData: withData, in: domain)
        }
    }

    private func handle(_ action: PluginAccountRow.Action, plugin: Plugin, member: Plugin.Account) {
        switch action {
        case .login:
            owner = member.id
            adding = false
            signingIn = true
        case .settings: sheet = .settings(plugin)
        case .toggle: turn(plugin, on: member.state == .disabled)
        case .restart:
            run { domain throws(PluginFailure) in
                try await coordinator.restartPlugin(plugin.id, account: member.id, in: domain)
            }
        case .remove:
            run { domain in
                hasData =
                    (try? await coordinator.pluginDetails(plugin.id, account: member.id, in: domain))?.hasData == true
                removingAccount = member
            }
        }
    }
    private func remove(_ member: Plugin.Account, withData: Bool) {
        run { domain throws(PluginFailure) in
            try await coordinator.signOutOfPlugin(id.pluginID, account: member.id, withData: withData, in: domain)
        }
    }
    private func restart() {
        run { domain throws(PluginFailure) in try await coordinator.restartPlugin(id.pluginID, in: domain) }
    }

    private func turn(_ plugin: Plugin, on: Bool) {
        run { domain throws(PluginFailure) in
            try await coordinator.updatePlugin(
                plugin.id, account: plugin.owner, version: plugin.version, enabled: on, in: domain)
        }
    }

    private func update(_ plugin: Plugin, to offered: OfferedPlugin) {
        run(String(localized: "Couldn't update it")) { domain throws(PluginFailure) in
            if let added = try await coordinator.startUpgrade(of: plugin.id, to: offered, in: domain) {
                sheet = .update(plugin, offered, added)
            }
        }
    }

    private func run(
        _ fallback: String = String(localized: "Couldn't change the plugin"),
        _ work: @escaping (DomainModel) async throws(PluginFailure) -> Void
    ) {
        guard !busy, let domain else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) { try await work(domain) } catch { show(error, fallback) }
        }
    }

    private func show(_ error: PluginFailure, _ fallback: String) {
        failure = error.sentence(fallback)
        details = error.details
    }
}

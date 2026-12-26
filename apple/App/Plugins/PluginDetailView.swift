import CoveKit
import SwiftUI

/// One plugin: its account, what stops it with the way out, and the kinds of events it receives.
struct PluginDetailView: View {
    let coordinator: AppCoordinator
    let id: ScopedPluginID
    let overTabBar: Bool

    @Environment(\.dismiss) private var dismiss
    @State private var types: [PluginEventType] = []
    @State private var failure: String?
    @State private var details = ""
    @State private var restarting = false
    @State private var signingIn = false

    private var domain: DomainModel? { coordinator.appStore.domain(id: id.domainID) }
    private var plugin: Plugin? { domain?.plugins.items[id.pluginID] }

    var body: some View {
        List {
            if let domain, let plugin {
                Section {
                    head(plugin, in: domain)
                    // Asked outside too: a timeline with nothing in it would still take a row.
                    if plugin.trouble(now: .now) != nil {
                        TimelineView(.everyMinute) { context in
                            if let trouble = plugin.trouble(now: context.date) { state(trouble, of: plugin) }
                        }
                    }
                }
                actions(plugin, in: domain)
                if let failure { Section { FailureLine(sentence: failure, details: details) } }
                if !types.isEmpty {
                    Section("Events") {
                        ForEach(types, id: \.type) { type in
                            NavigationLink(type.name) {
                                PluginEventsView(
                                    title: type.name, overTabBar: overTabBar,
                                    feed: PluginEventFeed(
                                        coordinator: coordinator, domain: domain, plugin: plugin.id, type: type.type))
                            }
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(plugin?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .fadesUnderTabBar(overTabBar, ground: Color(uiColor: .systemGroupedBackground))
        .navigationDestination(isPresented: $signingIn) {
            if let domain {
                PluginSignInPage(
                    coordinator: coordinator, domain: domain, pluginID: id.pluginID, overTabBar: overTabBar)
            }
        }
        .onChange(of: plugin == nil) { _, gone in
            // Removed on another client.
            if gone { dismiss() }
        }
        .task(id: Reading(version: plugin?.installedVersion, reachable: domain?.isReachable == true)) {
            guard let domain, domain.isReachable, plugin != nil else { return }
            do throws(PluginFailure) {
                types = try await coordinator.pluginEventTypes(id.pluginID, in: domain)
            } catch {
                show(error, String(localized: "Couldn't load the plugin"))
            }
        }
    }

    private struct Reading: Hashable {
        let version: String?
        let reachable: Bool
    }

    private func head(_ plugin: Plugin, in domain: DomainModel) -> some View {
        HStack(spacing: CoveTheme.Space.s1Half) {
            PluginIconView(
                coordinator: coordinator, domain: domain, icon: plugin.icon, size: CoveTheme.Size.markHero)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: plugin.name)
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)
                if let account = plugin.account {
                    Text(verbatim: account.name)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
            }
        }
        .accessibilityElement(children: .combine)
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
        if let remedy = plugin.trouble(now: .now)?.remedy {
            Section {
                switch remedy {
                case .signIn:
                    WideButton(title: plugin.state == .loginExpired ? "Sign In Again" : "Sign In", prominent: true) {
                        signingIn = true
                    }
                case .restart:
                    WideButton(title: "Restart", prominent: true) { restart(in: domain) }.disabled(restarting)
                }
            }
            .wideButtons()
            .disabled(!domain.isReachable)
        }
    }

    private func restart(in domain: DomainModel) {
        restarting = true
        failure = nil
        Task {
            defer { restarting = false }
            do throws(PluginFailure) {
                try await coordinator.restartPlugin(id.pluginID, in: domain)
            } catch {
                show(error, String(localized: "Couldn't change the plugin"))
            }
        }
    }

    private func show(_ error: PluginFailure, _ fallback: String) {
        failure = error.sentence(fallback)
        details = error.details
    }
}

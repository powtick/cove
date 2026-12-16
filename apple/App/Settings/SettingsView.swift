import CoveKit
import SwiftUI

/// Destinations that can be pushed programmatically inside Settings (e.g. “Update App” → About).
enum SettingsRoute: Hashable {
    case about
}

/// Settings surface (`design/modules.md` §3): one card of four rows — Account, General, Notifications, About.
///
/// Domains, devices, pairing, and leaving a domain live in the device module.
struct SettingsView: View {
    @Bindable var coordinator: AppCoordinator
    let isSheet: Bool

    @Environment(\.dismiss) private var dismiss
    /// The Account row's avatar grows with the text, like the icons on the other rows (components §16).
    @ScaledMetric(relativeTo: .body) private var accountRowAvatar = CoveTheme.Size.avatar

    var body: some View {
        Form {
            Section {
                if let domain = coordinator.appStore.currentDomain {
                    NavigationLink {
                        AccountSettingsView(coordinator: coordinator, domain: domain).id(domain.id)
                    } label: {
                        Label {
                            Text("Account").foregroundStyle(CoveTheme.Colors.text)
                        } icon: {
                            AvatarView(account: domain.account, size: accountRowAvatar)
                        }
                    }
                }

                NavigationLink {
                    GeneralSettingsView(coordinator: coordinator)
                } label: {
                    Label("General", systemImage: "slider.horizontal.3")
                        .foregroundStyle(CoveTheme.Colors.text)
                }

                if !coordinator.appStore.notificationDomains.isEmpty {
                    NavigationLink {
                        NotificationSettingsView(coordinator: coordinator)
                    } label: {
                        Label("Notifications", systemImage: "bell")
                            .foregroundStyle(CoveTheme.Colors.text)
                    }
                }

                NavigationLink(value: SettingsRoute.about) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Label("About", systemImage: "info.circle")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        if coordinator.appUpdate.state.showsAboutAction {
                            StatusDotView(state: .waiting, size: CoveTheme.Size.dotSmall)
                        }
                        Text(coordinator.appVersion)
                            .font(CoveTheme.Typography.code)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
                .accessibilityValue(aboutUpdateLabel)
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if isSheet {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close")
                }
            }
        }
    }

    private var aboutUpdateLabel: String {
        switch coordinator.appUpdate.state {
        case .required: String(localized: "App update required")
        case .available: String(localized: "Update available")
        case .none: ""
        }
    }
}

/// General page (`design/modules.md` §3): appearance.
struct GeneralSettingsView: View {
    @Bindable var coordinator: AppCoordinator

    var body: some View {
        Form {
            Section {
                Picker(
                    "Appearance",
                    selection: Binding(
                        get: { coordinator.preferences.appearance },
                        set: { next in Task { await coordinator.setAppearance(next) } }
                    )
                ) {
                    Text("System").tag(AppearancePreference.system)
                    Text("Light").tag(AppearancePreference.light)
                    Text("Dark").tag(AppearancePreference.dark)
                }
            }
        }
        .navigationTitle("General")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Per-domain notification switches backed by `_cove/client/notify_prefs` and `_cove/client/set_notify_prefs`.
struct NotificationSettingsView: View {
    @Bindable var coordinator: AppCoordinator

    @State private var selectedDomainID: String?
    @State private var isLoading = false
    @State private var isUpdating = false
    @State private var errorMessage: String?

    private var domains: [DomainModel] { coordinator.appStore.notificationDomains }

    private var activeDomain: DomainModel? {
        domains.first { $0.id == selectedDomainID } ?? domains.first(where: \.isReachable) ?? domains.first
    }

    private var currentPrefs: NotifyPrefs {
        guard let id = activeDomain?.id else {
            return NotifyPrefs(pending: true, done: true, error: true, sound: true)
        }
        return coordinator.notifyPrefsByDomain[id]
            ?? NotifyPrefs(pending: true, done: true, error: true, sound: true)
    }

    var body: some View {
        Form {
            if domains.count > 1 {
                Section {
                    Picker(
                        "Domain",
                        selection: Binding(
                            get: { activeDomain?.id ?? "" },
                            set: { selectedDomainID = $0 }
                        )
                    ) {
                        ForEach(domains) { domain in
                            Text(domain.record.name).tag(domain.id)
                        }
                    }
                }
            }

            if let errorMessage {
                Section {
                    HStack(spacing: CoveTheme.Space.s1) {
                        StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                        Text(errorMessage)
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.err)
                    }
                }
            }

            if let domain = activeDomain {
                Section {
                    toggleRow("Needs action", keyPath: \.pending, domain: domain)
                    toggleRow("Completed", keyPath: \.done, domain: domain)
                    toggleRow("Errors", keyPath: \.error, domain: domain)
                    toggleRow("Sound", keyPath: \.sound, domain: domain)
                }
                .disabled(!domain.isReachable || isLoading || isUpdating)
            } else {
                Section {
                    Text("No domains configured")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }
        }
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: activeDomain.flatMap { $0.isReachable ? $0.id : nil }) {
            guard let domain = activeDomain, domain.isReachable else { return }
            await loadPrefs(domainID: domain.id)
        }
    }

    private func toggleRow(
        _ title: LocalizedStringKey,
        keyPath: WritableKeyPath<NotifyPrefs, Bool>,
        domain: DomainModel
    ) -> some View {
        Toggle(
            title,
            isOn: Binding(
                get: { currentPrefs[keyPath: keyPath] },
                set: { next in
                    var updated = currentPrefs
                    updated[keyPath: keyPath] = next
                    Task { await savePrefs(updated, domainID: domain.id) }
                }
            )
        )
    }

    private func loadPrefs(domainID: String) async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            _ = try await coordinator.loadNotifyPrefs(domainID: domainID)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
        }
    }

    private func savePrefs(_ prefs: NotifyPrefs, domainID: String) async {
        isUpdating = true
        errorMessage = nil
        defer { isUpdating = false }
        do {
            _ = try await coordinator.updateNotifyPrefs(domainID: domainID, prefs: prefs)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
        }
    }
}

/// About page showing iOS app version and each configured domain's hub version (`design/modules.md` §3).
struct AboutSettingsView: View {
    @Bindable var coordinator: AppCoordinator

    var body: some View {
        Form {
            Section {
                HStack {
                    Text("App Version")
                        .foregroundStyle(CoveTheme.Colors.text)
                    Spacer()
                    Text(coordinator.appVersion)
                        .font(CoveTheme.Typography.code)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                if coordinator.appUpdate.state.showsAboutAction {
                    Button("Update in TestFlight") {
                        Task { await AppUpdateOpener.openTestFlight() }
                    }
                }
            }

            if !coordinator.appStore.domains.isEmpty {
                Section("Hubs") {
                    ForEach(coordinator.appStore.domains, id: \.id) { domain in
                        LabeledContent {
                            Text(domain.domainInfo?.hubVersion ?? domain.hello?.hub.version ?? "—")
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        } label: {
                            Text(domain.record.name)
                                .foregroundStyle(CoveTheme.Colors.text)
                            if case .clientOutdated(let minimum) = domain.connectionState, !minimum.isEmpty {
                                Text("Minimum app version: \(minimum)")
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await coordinator.checkForAppUpdates()
        }
    }
}

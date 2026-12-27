import CoveKit
import SwiftUI

/// The frame the plugins' dialogs share: a system form, × and one action at the top.
struct PluginSheet<Fields: View>: View {
    let title: Text
    let action: LocalizedStringKey
    let ready: Bool
    let busy: Bool
    /// Closing would lose something.
    var changed = false
    let submit: () -> Void
    @ViewBuilder let fields: () -> Fields

    @Environment(\.dismiss) private var dismiss
    @State private var discarding = false

    var body: some View {
        NavigationStack {
            Form { fields() }
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            if changed { discarding = true } else { dismiss() }
                        } label: {
                            Image(systemName: "xmark")
                        }
                        .accessibilityLabel("Close")
                        .disabled(busy)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if busy {
                            ProgressView()
                        } else {
                            Button(action, action: submit).disabled(!ready)
                        }
                    }
                }
        }
        .interactiveDismissDisabled(busy || changed)
        .alert("Discard changes?", isPresented: $discarding) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Unsaved changes will be lost")
        }
    }
}

/// The dialogs over a plugin's page.
enum PluginSheetKind: Identifiable {
    case settings(Plugin)
    /// Another account of the same service.
    case account(OfferedPlugin)
    /// A version that asks for more than the one installed.
    case update(Plugin, OfferedPlugin, PluginAdditions)

    var id: String {
        switch self {
        case .settings: "settings"
        case .account: "account"
        case .update: "update"
        }
    }
}

struct PluginSheets: ViewModifier {
    let coordinator: AppCoordinator
    let domain: DomainModel?
    @Binding var sheet: PluginSheetKind?
    let onOpen: (_ plugin: ScopedPluginID, _ new: Bool) -> Void

    func body(content: Content) -> some View {
        content.sheet(item: $sheet) { sheet in
            if let domain {
                switch sheet {
                case .settings(let plugin):
                    PluginSettingsSheet(coordinator: coordinator, domain: domain, plugin: plugin)
                case .account(let offered):
                    PluginAccountSheet(coordinator: coordinator, domain: domain, offered: offered) {
                        open($0, domain, new: true)
                    }
                case .update(let plugin, let offered, let added):
                    PluginUpdateSheet(
                        coordinator: coordinator, domain: domain, plugin: plugin, offered: offered, added: added
                    ) { open(plugin.id, domain, new: false) }
                }
            }
        }
    }

    private func open(_ plugin: String, _ domain: DomainModel, new: Bool) {
        onOpen(ScopedPluginID(domainID: domain.id, pluginID: plugin), new)
    }
}

/// Adding a repository: a library, or one plugin.
struct PluginRepositorySheet: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let onAdded: (PluginLibrary) -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var typing: Bool
    @State private var address = ""
    @State private var busy = false
    @State private var failure: PluginFailure?

    private var url: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let ready = !url.isEmpty && domain.isReachable
        PluginSheet(title: Text("Remote Repository"), action: "Add", ready: ready, busy: busy, submit: add) {
            Section {
                TextField(
                    "Repository address", text: $address,
                    // design-lint: allow H13 states.md §4: what an address looks like.
                    prompt: Text(verbatim: "https://github.com/you/my-plugins")
                )
                // A field with a prompt doesn't read its own name.
                .accessibilityLabel("Repository address")
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .focused($typing)
                .onSubmit { if ready, !busy { add() } }
            }
            if let failure {
                Section {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't add it")), details: failure.details)
                }
                .listRowBackground(Color.clear)
            }
        }
        .onAppear { typing = true }
        .onChange(of: address) { failure = nil }
        .onChange(of: busy) { _, reading in
            // Return put the keyboard away; refused, the address is there to be corrected.
            if !reading, failure != nil { typing = true }
        }
    }

    private func add() {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) {
                let library = try await coordinator.addPluginLibrary(url, in: domain)
                dismiss()
                onAdded(library)
            } catch { failure = error }
        }
    }
}

/// Another account of a plugin that is installed: it only needs a short name of its own.
private struct PluginAccountSheet: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let offered: OfferedPlugin
    let onInstalled: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var key: String
    @State private var busy = false
    @State private var failure: PluginFailure?

    init(
        coordinator: AppCoordinator, domain: DomainModel, offered: OfferedPlugin,
        onInstalled: @escaping (String) -> Void
    ) {
        self.coordinator = coordinator
        self.domain = domain
        self.offered = offered
        self.onInstalled = onInstalled
        _key = State(initialValue: domain.plugins.freeKey(for: offered.offer.manifest.id))
    }

    private var problem: LocalizedStringKey? {
        if !PluginRules.validKey(key) {
            return "Lower-case letters, digits and -, starting with a letter, at most 20 characters"
        }
        // The one being installed is in the list before its answer is here.
        return !busy && domain.plugins.items.values.contains { $0.key == key } ? "This short name is in use" : nil
    }

    var body: some View {
        PluginSheet(
            title: Text("Add a \(offered.offer.manifest.name) Account"), action: "Add",
            ready: problem == nil && domain.isReachable, busy: busy, submit: add
        ) {
            Section {
                PluginTextRow(label: String(localized: "Short name"), text: $key, invalid: problem != nil).disabled(
                    busy)
            } footer: {
                if let problem { RegistrationError(problem) }
            }
            if let failure {
                Section {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't install it")),
                        details: failure.details)
                }
                .listRowBackground(Color.clear)
            }
        }
    }

    private func add() {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) {
                let plugin = try await coordinator.installPlugin(offered, key: key, in: domain)
                dismiss()
                onInstalled(plugin.id)
            } catch { failure = error }
        }
    }
}

/// What the new version asks for that the installed one did not, before it runs.
private struct PluginUpdateSheet: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let plugin: Plugin
    let offered: OfferedPlugin
    let added: PluginAdditions
    let onUpdated: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var failure: PluginFailure?

    var body: some View {
        PluginSheet(
            title: Text("Update \(plugin.name) to \(offered.offer.manifest.version)"), action: "Update",
            ready: domain.isReachable, busy: busy, submit: update
        ) {
            section("Also connects to", added.hosts)
            section("New events", added.events)
            section("New tools", added.tools)
            section("To fill in", added.settings)
            if let failure {
                Section {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't update it")), details: failure.details)
                }
                .listRowBackground(Color.clear)
            }
        }
    }

    @ViewBuilder private func section(_ title: LocalizedStringKey, _ names: [String]) -> some View {
        if !names.isEmpty {
            Section(title) { ForEach(names, id: \.self) { Text(verbatim: $0) } }
        }
    }

    private func update() {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) {
                try await coordinator.upgradePlugin(plugin.id, to: offered, in: domain)
                dismiss()
                onUpdated()
            } catch { failure = error }
        }
    }
}

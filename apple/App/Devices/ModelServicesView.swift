import CoveKit
import SwiftUI

/// The hub's second level. Pushing a form captures its original version, even if another client
/// changes the same registration while the form is open.
struct ModelServicesView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @State private var adding: Addition?
    @State private var failed = false

    private enum Addition: Hashable {
        case provider
        case model(Provider)
    }

    var body: some View {
        let providers = domain.orderedProviders
        List {
            ForEach(providers, id: \.id) { provider in
                Section {
                    NavigationLink {
                        ProviderForm(coordinator: coordinator, domain: domain, editing: provider)
                    } label: {
                        providerLabel(provider)
                    }
                    ForEach(domain.modelsByProvider[provider.id] ?? [], id: \.id) { model in
                        NavigationLink {
                            ModelForm(coordinator: coordinator, domain: domain, provider: provider, editing: model)
                        } label: {
                            Text(verbatim: model.name)
                                .padding(.leading, CoveTheme.Size.mark + CoveTheme.Space.s1)
                        }
                    }
                    addButton("Add Model") { adding = .model(provider) }
                } header: {
                    if provider.id == providers.first?.id { Text("Model Services") }
                }
            }
            Section {
                addButton("Add Provider") { adding = .provider }
            } header: {
                if providers.isEmpty { Text("Model Services") }
            }
            if failed && domain.isReachable {
                Section {
                    HStack {
                        Text("Couldn’t load model services")
                            .foregroundStyle(CoveTheme.Colors.err)
                        Spacer()
                        Button("Retry") { Task { await load() } }
                            .buttonStyle(.coveTintedWords)
                    }
                }
            }
        }
        .disabled(!domain.isReachable)
        .navigationTitle(domain.record.name)
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $adding) { addition in
            switch addition {
            case .provider:
                ProviderForm(coordinator: coordinator, domain: domain)
            case .model(let provider):
                ModelForm(coordinator: coordinator, domain: domain, provider: provider)
            }
        }
        .task(id: domain.servicesRevision) { await load() }
    }

    private func providerLabel(_ provider: Provider) -> some View {
        HStack(alignment: .center, spacing: CoveTheme.Space.s1) {
            AgentMarkView(agentID: provider.agent)
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text(verbatim: provider.name).fixedSize()
                    Spacer()
                    keyHint(provider)
                }
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    Text(verbatim: provider.name)
                    keyHint(provider)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(verbatim: AgentDisplay.name(for: provider.agent)))
    }

    @ViewBuilder private func keyHint(_ provider: Provider) -> some View {
        if let hint = provider.keyLast4, !hint.isEmpty {
            Text(verbatim: "…\(hint)")
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.text2)
                .fixedSize()
        }
    }

    private func addButton(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "plus").frame(width: CoveTheme.Size.mark)
                Text(title)
            }
            .foregroundStyle(CoveTheme.Colors.text2)
        }
        .buttonStyle(.coveLabelRow)
    }

    private func load() async {
        guard domain.isReachable else { return }
        failed = false
        do {
            try await coordinator.loadRegisteredModels(in: domain)
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

import CoveKit
import SwiftUI

struct ProviderForm: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @State private var draft: ProviderDraft
    @State private var issue: ModelServiceIssue?

    init(coordinator: AppCoordinator, domain: DomainModel, editing: Provider? = nil) {
        self.coordinator = coordinator
        self.domain = domain
        _draft = State(initialValue: ProviderDraft(editing: editing))
    }

    var body: some View {
        let providers = domain.orderedProviders
        let toml = draft.format == .toml
        RegistrationPage(
            domain: domain, title: draft.original?.name ?? String(localized: "Add Provider"),
            canSave: draft.canSave(in: providers), issue: $issue, deletion: deletion,
            submit: save
        ) {
            if draft.original == nil {
                Picker(
                    "Agent",
                    selection: Binding(
                        get: { draft.agent },
                        set: { id in
                            draft.selectAgent(id)
                            issue = issue?.afterFieldEdit
                        })
                ) {
                    ForEach(ProviderForms.agents, id: \.self) { id in
                        Text(verbatim: AgentDisplay.name(for: id)).tag(id)
                    }
                }
                .pickerStyle(.segmented)
            }
            Section {
                if draft.original != nil {
                    LabeledContent("Agent", value: AgentDisplay.name(for: draft.agent))
                }
                LabeledContent("Name") {
                    TextField("", text: $draft.name, prompt: Text(verbatim: ProviderExamples.name))
                        .accessibilityLabel("Name")
                        .multilineTextAlignment(.trailing)
                        .registrationField(
                            invalid: draft.nameTaken(in: providers) || draft.name.contains("\0") || issue == .nameTaken
                        )
                        .onChange(of: draft.name) { issue = issue?.afterFieldEdit }
                }
            } footer: {
                if issue == .nameTaken || draft.nameTaken(in: providers) {
                    RegistrationError("This name is already in use")
                }
            }
            NativeConfigEditor(
                label: toml ? "config.toml" : "Environment variables",
                example: toml ? ProviderExamples.toml : ProviderExamples.env,
                text: $draft.config, issue: toml && issue == .invalidKey ? nil : issue
            )
            .onChange(of: draft.config) { issue = issue?.afterFieldEdit }
            if toml {
                Section {
                    LabeledContent("Key") {
                        SecureField("", text: $draft.key, prompt: Text(verbatim: keyHint))
                            .accessibilityLabel("Key")
                            .font(CoveTheme.Typography.code)
                            .keyboardType(.asciiCapable)
                            .multilineTextAlignment(.trailing)
                            .registrationField(invalid: issue == .invalidKey)
                            .onChange(of: draft.key) { issue = issue?.afterFieldEdit }
                    }
                } footer: {
                    if issue == .invalidKey { RegistrationError("The key isn't valid") }
                }
            }
        }
    }

    private var keyHint: String {
        guard let hint = draft.original?.keyLast4, !hint.isEmpty else { return ProviderExamples.apiKey }
        return "…\(hint)"
    }

    private func save() async throws {
        try await coordinator.saveProvider(draft, in: domain)
    }

    private var deletion: RegistrationDeletion? {
        guard let original = draft.original else { return nil }
        let consequence =
            switch domain.registeredModelCount(for: original.id) {
            case nil: String(localized: "The key can't be recovered, and all its models are deleted with it")
            case 0: String(localized: "The key can't be recovered")
            case 1: String(localized: "The key can't be recovered, and its model is deleted with it")
            case let count?:
                String(localized: "The key can't be recovered, and its \(count) models are deleted with it")
            }
        return RegistrationDeletion(
            label: "Delete Provider", question: "Delete provider “\(original.name)”?", consequence: consequence
        ) {
            try await coordinator.removeProvider(original, in: domain)
        }
    }
}

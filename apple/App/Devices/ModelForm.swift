import CoveKit
import SwiftUI

struct ModelForm: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @State private var draft: ModelDraft
    @State private var issue: ModelServiceIssue?

    init(coordinator: AppCoordinator, domain: DomainModel, provider: Provider, editing: ProviderModel? = nil) {
        self.coordinator = coordinator
        self.domain = domain
        _draft = State(initialValue: ModelDraft(provider: provider, editing: editing))
    }

    var body: some View {
        let models = domain.modelsByProvider[draft.provider.id] ?? []
        let taken = draft.nameTaken(in: models) || issue == .nameTaken
        RegistrationPage(
            domain: domain, title: draft.original?.name ?? String(localized: "Add Model"),
            canSave: draft.canSave(in: models), issue: $issue, deletion: deletion,
            submit: save
        ) {
            Section {
                LabeledContent("Model name") {
                    TextField("", text: $draft.name, prompt: Text(verbatim: ProviderExamples.modelName))
                        .accessibilityLabel("Model name")
                        .keyboardType(.asciiCapable)
                        .multilineTextAlignment(.trailing)
                        .registrationField(invalid: taken || (!draft.name.isEmpty && !draft.validName))
                        .onChange(of: draft.name) { issue = issue?.afterFieldEdit }
                }
                LabeledContent("Context window") {
                    TextField("", text: $draft.context, prompt: Text(verbatim: String(ProviderExamples.contextWindow)))
                        .accessibilityLabel("Context window")
                        .keyboardType(.numberPad)
                        .multilineTextAlignment(.trailing)
                        .registrationField(invalid: !draft.context.isEmpty && draft.contextWindow == nil)
                        .onChange(of: draft.context) { issue = issue?.afterFieldEdit }
                }
            } footer: {
                if taken { RegistrationError("This name is already in use") }
            }
            Section("Thinking effort") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: CoveTheme.Space.tight) {
                        ForEach(draft.availableEfforts, id: \.self) { effort in
                            effortButton(effort)
                        }
                    }
                }
                if draft.defaultEffort != nil {
                    Picker("Default effort", selection: $draft.defaultEffort) {
                        ForEach(draft.efforts, id: \.self) { effort in
                            Text(verbatim: effort).tag(Optional(effort))
                        }
                    }
                    .pickerStyle(.menu)
                }
            }
            Section {
                Toggle("Multimodal", isOn: $draft.imageInput)
                    .toggleStyle(.switch)
            }
            NativeConfigEditor(
                label: "Other", example: draft.format == .toml ? ProviderExamples.tomlOther : ProviderExamples.envOther,
                text: $draft.other, issue: issue
            )
            .onChange(of: draft.other) { issue = issue?.afterFieldEdit }
        }
    }

    private func effortButton(_ effort: String) -> some View {
        let selected = draft.efforts.contains(effort)
        return Button {
            draft.toggleEffort(effort)
        } label: {
            Text(verbatim: effort)
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .padding(.horizontal, CoveTheme.Space.s1)
                .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                .overlay {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.field)
                        .strokeBorder(
                            selected ? CoveTheme.Colors.lineStrong : CoveTheme.Colors.hair,
                            lineWidth: selected ? CoveTheme.Size.selectedStroke : CoveTheme.Size.stroke)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.coveSurface(CoveTheme.Radius.field))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func save() async throws {
        try await coordinator.saveModel(draft, in: domain)
    }

    private var deletion: RegistrationDeletion? {
        guard let original = draft.original else { return nil }
        return RegistrationDeletion(
            label: "Delete Model", question: "Delete model “\(original.name)”?",
            consequence: String(localized: "Sessions using it pick another model when they resume")
        ) {
            try await coordinator.removeModel(original, in: domain)
        }
    }
}

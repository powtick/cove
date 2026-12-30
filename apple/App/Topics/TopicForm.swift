import CoveKit
import SwiftUI

/// The sheet a topic is made on (design/topics.md §8): its name, and what leads it: a new session unless one that is there
/// is picked, from a menu or already the one it was opened on. With a new one it goes on to the page that is started on.
struct TopicForm: View {
    @Bindable var model: TopicFormModel
    let onNew: (TopicFormModel) -> Void
    let onCreated: (ScopedSessionID) -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var naming: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section("Topic name") {
                    // design-lint: allow H13 states.md §4: the name it gets when none is written.
                    TextField("Topic name", text: $model.name, prompt: Text(verbatim: model.defaultName))
                        .focused($naming)
                        .submitLabel(model.picked == nil ? .next : .done)
                        .onSubmit(proceed)
                        .accessibilityLabel("Topic name")
                }
                if let failure = model.failure {
                    Section { FailureLine(failure: failure) }.listRowBackground(Color.clear)
                }
                Section("Main session") {
                    if let from = model.from {
                        existing(from)
                    } else {
                        new
                        there
                    }
                }
                if model.repositories.available {
                    TopicRepositorySection(form: model)
                }
            }
            .disabled(model.saving)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(model.from == nil ? "New Topic" : "Make a Topic")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close")
                    .disabled(model.saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.saving {
                        ProgressView()
                    } else {
                        Button(model.picked == nil ? "Next" : "Create", action: proceed)
                            .accessibilityIdentifier("create-topic")
                    }
                }
            }
        }
        // On a session the name is all there is to write; else what leads it comes first.
        .onAppear { naming = model.from != nil }
        .interactiveDismissDisabled(model.saving)
        .presentationDetents(model.repositories.available ? [.large] : [.medium, .large])
    }

    private func proceed() {
        guard model.picked == nil else {
            Task {
                guard let made = await model.create() else { return }
                dismiss()
                onCreated(made)
            }
            return
        }
        dismiss()
        onNew(model)
    }

    private var new: some View {
        Button(action: model.pickNew) {
            HStack(spacing: CoveTheme.Space.s1) {
                ChoiceCheck(on: model.picked == nil)
                Text("New Session")
                Spacer(minLength: 0)
            }
            .foregroundStyle(CoveTheme.Colors.text)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .accessibilityAddTraits(model.picked == nil ? .isSelected : [])
        .accessibilityIdentifier("topic-new-session")
    }

    private var there: some View {
        let sessions = model.existing
        return MenuRow(
            title: String(localized: "Existing Session"),
            value: sessions.first { $0.scopedID == model.picked }?.displayTitle,
            truncation: .tail,
            chosen: model.picked != nil
        ) {
            ForEach(sessions) { entry in
                Toggle(
                    isOn: Binding(get: { entry.scopedID == model.picked }, set: { _ in model.pick(entry.scopedID) })
                ) {
                    Text(verbatim: entry.displayTitle)
                    place(entry)
                    AgentMarkImage(agentID: entry.agent)
                }
            }
        }
        .disabled(sessions.isEmpty)
        .accessibilityIdentifier("topic-existing")
    }

    /// The conversation the sheet was opened on.
    @ViewBuilder private func existing(_ id: ScopedSessionID) -> some View {
        if let entry = model.existing.first(where: { $0.scopedID == id }) {
            HStack(spacing: CoveTheme.Space.s1) {
                AgentMarkView(agentID: entry.agent, state: entry.dotState)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: entry.displayTitle).foregroundStyle(CoveTheme.Colors.text)
                    place(entry)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .truncationMode(.middle)
                }
                .lineLimit(1)
            }
        }
    }

    /// How many sessions come along with one, or where it works.
    private func place(_ entry: SessionListEntry) -> Text {
        let along = model.along(entry.scopedID)
        if along > 0 { return Text("With \(along) it sent out") }
        return Text(
            verbatim: [entry.deviceName, entry.repoName, entry.branch].filter { !$0.isEmpty }.joined(separator: " · "))
    }
}

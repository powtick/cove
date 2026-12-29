import CoveKit
import SwiftUI

/// The sheet a topic is made on (design/topics.md §8): its name, and what leads it: a new session, which goes on to the
/// page it is started on, or one that is there, from a menu or already the one it was opened on.
struct TopicForm: View {
    @Bindable var model: TopicFormModel
    let onNew: (_ name: String) -> Void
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
                        Button("Create") { Task { if let made = await model.create() { finish(made) } } }
                            .disabled(!model.canCreate)
                            .accessibilityIdentifier("create-topic")
                    }
                }
            }
        }
        // On a session the name is all there is to write; else what leads it comes first.
        .onAppear { naming = model.from != nil }
        .interactiveDismissDisabled(model.saving)
        .presentationDetents([.medium, .large])
    }

    private func finish(_ session: ScopedSessionID) {
        dismiss()
        onCreated(session)
    }

    private var new: some View {
        Button {
            dismiss()
            onNew(model.writtenName)
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Text("New Session")
                Spacer(minLength: CoveTheme.Space.s1)
                Image(systemName: "chevron.right")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(CoveTheme.Colors.text)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("topic-new-session")
    }

    private var there: some View {
        let sessions = model.existing
        return MenuRow(
            title: String(localized: "Existing Session"),
            value: sessions.first { $0.scopedID == model.picked }?.displayTitle,
            truncation: .tail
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

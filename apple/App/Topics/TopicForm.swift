import CoveKit
import SwiftUI

/// The sheet a topic is made on (design/topics.md §8): its name, and what leads it: a new session, which goes on to the
/// page it is started on, or one that is there, from a list or already the one it was opened on.
struct TopicForm: View {
    @Bindable var model: TopicFormModel
    let onNew: (_ name: String) -> Void
    let onCreated: (ScopedSessionID) -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var naming: Bool
    @State private var query = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("Topic name") {
                    // design-lint: allow H13 states.md §4: the name it gets when none is written.
                    TextField("Topic name", text: $model.name, prompt: Text(verbatim: model.defaultName))
                        .focused($naming)
                        .accessibilityLabel("Topic name")
                }
                // Right under the name: the sessions to choose from can be many.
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
        // With a list to choose from, the keyboard would hide it.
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
                Image(systemName: "square.and.pencil")
                    .imageScale(.small)
                    .frame(minWidth: CoveTheme.Size.mark)
                    .accessibilityHidden(true)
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

    @ViewBuilder private var there: some View {
        let found = model.existing(query)
        TextField("Search", text: $query)  // design-lint: allow H13
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
        ForEach(found) { entry in
            Button {
                model.pick(entry.scopedID)
            } label: {
                row(entry, checked: entry.scopedID == model.picked)
            }
            .accessibilityAddTraits(entry.scopedID == model.picked ? .isSelected : [])
        }
        if found.isEmpty, !query.isEmpty {
            Text("No results for “\(query)”").foregroundStyle(CoveTheme.Colors.text2)
        }
    }

    @ViewBuilder private func existing(_ id: ScopedSessionID) -> some View {
        if let entry = model.existing("").first(where: { $0.scopedID == id }) { row(entry, checked: false) }
    }

    /// A conversation: how many sessions come along with it, or where it works.
    private func row(_ entry: SessionListEntry, checked: Bool) -> some View {
        let along = model.along(entry.scopedID)
        let place = [entry.deviceName, entry.repoName, entry.branch].filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: CoveTheme.Space.s1) {
            AgentMarkView(agentID: entry.agent, state: entry.dotState)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: entry.displayTitle).foregroundStyle(CoveTheme.Colors.text).lineLimit(1)
                Group {
                    if along > 0 { Text("With \(along) it sent out") } else { Text(verbatim: place) }
                }
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
                .lineLimit(1)
                .truncationMode(.middle)
            }
            Spacer(minLength: CoveTheme.Space.s1)
            if checked { Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.text) }
        }
        .contentShape(Rectangle())
    }
}

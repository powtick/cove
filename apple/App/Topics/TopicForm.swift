import CoveKit
import SwiftUI

/// The form that makes a topic (design/topics.md §4): its name, and the main session, a new one with the new-session
/// page's own choices or one that is there. Nothing has to be written to start with.
struct TopicForm: View {
    @Bindable var model: TopicFormModel
    let onCreated: (ScopedSessionID) -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var naming: Bool
    @FocusState private var unused: Bool
    @State private var choosing = false
    @State private var picker: AttachmentPicker?
    @State private var query = ""

    /// More than these are found by typing.
    private static let listed = 20

    var body: some View {
        NavigationStack {
            Form {
                Section("Topic name") {
                    TextField("", text: $model.name).focused($naming).accessibilityLabel("Topic name")
                }
                // Right under the name: the sessions to choose from can be many.
                if let notice = model.box.unknownRequest {
                    Section {
                        UnknownRequestBannerView(
                            notice: notice,
                            onCheckStatus: {
                                Task { if let made = await model.box.checkUnknownRequest() { finish(made) } }
                            },
                            onDismiss: { model.box.dismissUnknownRequest() })
                    }
                    .listRowBackground(Color.clear)
                }
                if let failure = model.failure {
                    Section { FailureLine(failure: failure) }.listRowBackground(Color.clear)
                }
                if let from = model.from {
                    Section("Main session") { existing(from) }
                } else {
                    Section("Main session") {
                        Picker("Main session", selection: $model.main) {
                            Text("New").tag(TopicFormModel.Main.fresh)
                            Text("Existing").tag(TopicFormModel.Main.existing)
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    }
                    if model.main == .fresh { fresh } else { there }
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
        .onAppear { naming = true }
        .interactiveDismissDisabled(model.saving)
        .presentationDetents([.medium, .large])
        .sheet(isPresented: $choosing) {
            EnvironmentSheet(model: model.box) { choosing = false }
        }
        .task(id: model.box.modelTarget) { await model.box.loadModelMenu() }
    }

    private func finish(_ session: ScopedSessionID) {
        dismiss()
        onCreated(session)
    }

    @ViewBuilder private var fresh: some View {
        let box = model.box
        Section {
            if model.domains.count > 1 {
                Picker(
                    "Domain",
                    selection: Binding(get: { box.domainID }, set: { if let id = $0 { model.choose(domain: id) } })
                ) {
                    ForEach(model.domains) { Text(verbatim: $0.record.name).tag(String?.some($0.id)) }
                }
            }
            NewSessionTargetBar(model: box, locked: box.visibleComposerBlock != nil) {
                naming = false
                choosing = true
            }
            .listRowInsets(.horizontal, CoveTheme.Space.s1)
            NewSessionBox(model: box, promptFocused: $unused, picker: $picker, writes: .nothing)
                .listRowInsets(EdgeInsets())
        } footer: {
            if let unavailable = box.unavailableReason { Text(verbatim: unavailable.sentence) }
        }
    }

    @ViewBuilder private var there: some View {
        let found = model.existing(query)
        Section {
            TextField("Search", text: $query)  // design-lint: allow H13
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            ForEach(found.prefix(Self.listed)) { entry in
                Button {
                    model.picked = entry.scopedID
                } label: {
                    row(entry, checked: entry.scopedID == model.picked)
                }
                .accessibilityAddTraits(entry.scopedID == model.picked ? .isSelected : [])
            }
            if found.isEmpty, !query.isEmpty {
                Text("No results for “\(query)”").foregroundStyle(CoveTheme.Colors.text2)
            }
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

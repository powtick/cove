import CoveKit
import SwiftUI

/// The dialog every way in opens (`design/modules.md` §2): New, a part of an automation's page.
struct AutomationEditor: View {
    @Bindable var model: AutomationEditorModel

    @Environment(\.dismiss) private var dismiss
    @FocusState private var promptFocused: Bool
    @State private var showsEnvironment = false
    @State private var picker: AttachmentPicker?
    @State private var discarding = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(
                        "Name", text: $model.name,
                        // design-lint: allow H13 states.md §4: the name it gets when none is written.
                        prompt: model.defaultName.isEmpty ? Text("Name") : Text(verbatim: model.defaultName)
                    )
                }
                AutomationTriggerFields(model: model)
                AutomationActionFields(
                    model: model, promptFocused: $promptFocused, picker: $picker,
                    chooseEnvironment: {
                        promptFocused = false
                        showsEnvironment = true
                    })
                if let failure = model.failure ?? model.box.failure {
                    Section { FailureLine(failure: failure) }
                        .listRowBackground(Color.clear)
                }
            }
            .disabled(model.saving)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(model.original == nil ? "New Automation" : "Edit Automation")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        if model.hasChanges { discarding = true } else { dismiss() }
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
                        Button(model.original == nil ? "Create" : "Save") {
                            Task { if await model.save() { dismiss() } }
                        }
                        .disabled(!model.canSave)
                    }
                }
            }
        }
        .interactiveDismissDisabled(model.hasChanges || model.saving)
        .alert("Discard changes?", isPresented: $discarding) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Unsaved changes will be lost")
        }
        .sheet(isPresented: $showsEnvironment) {
            EnvironmentSheet(model: model.box, offersNewWorktree: false) { showsEnvironment = false }
        }
        .modifier(
            AttachmentPickers(
                picker: $picker, onPhoto: { await model.box.addPhoto(data: $0) }, onFile: model.box.addFile(at:)))
    }
}

/// What it does: whether each run opens a session of its own or all go on in the same one, then the new-session page's
/// own target and box, saved instead of sent.
private struct AutomationActionFields: View {
    @Bindable var model: AutomationEditorModel
    var promptFocused: FocusState<Bool>.Binding
    @Binding var picker: AttachmentPicker?
    let chooseEnvironment: () -> Void

    private func target(_ coordinator: AppCoordinator, _ domain: DomainModel) -> some View {
        EventDestinationPicker(
            coordinator: coordinator, domain: domain, destination: $model.destination, automation: true)
    }
    private var chip: AutomationEventTitle? {
        guard let coordinator = model.coordinator, let domain = model.domain, let event = model.event else {
            return nil
        }
        return AutomationEventTitle(coordinator: coordinator, domain: domain, event: event, chip: true)
    }

    private var writes: NewSessionBox.Writes {
        model.writes ? .message : model.isCommand ? .command : .launch
    }

    var body: some View {
        let box = model.box
        Section("Action") {
            // A command's terminal ends with it: there is nothing to go on in.
            if !model.isCommand, let coordinator = model.coordinator, let domain = model.domain {
                ViewThatFits(in: .horizontal) {
                    HStack { target(coordinator, domain) }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading) { target(coordinator, domain) }
                }.buttonStyle(.borderless)
            }
            if !model.writes {
                NewSessionTargetBar(
                    model: box, locked: box.visibleComposerBlock != nil, onOpen: chooseEnvironment
                )
                .listRowInsets(.horizontal, CoveTheme.Space.s1)
                .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + CoveTheme.Space.s1Half }
                if model.canHaveWorktree { Toggle("Own worktree", isOn: $model.ownWorktree) }
            }
        }
        Section {
            NewSessionBox(model: box, promptFocused: promptFocused, picker: $picker, writes: writes, event: chip)
                .listRowInsets(EdgeInsets())
        } footer: {
            if !model.writes, let unavailable = box.unavailableReason { Text(verbatim: unavailable.sentence) }
        }
        .task(id: writes == .launch ? box.modelTarget : nil) { if writes == .launch { await box.loadModelMenu() } }
        if model.canCloseSession || model.hasInbox {
            Section("After a success") {
                if model.hasInbox { Toggle("Put the result in the inbox", isOn: $model.reports) }
                if model.canCloseSession { Toggle("Close the session", isOn: $model.closesSession) }
            }
        }
    }
}

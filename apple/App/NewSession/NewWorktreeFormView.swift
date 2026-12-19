import CoveKit
import SwiftUI

/// A pushed form for a new or existing branch. Done selects the target and defers creation to the first send.
struct NewWorktreeFormView: View {
    @Bindable var model: NewSessionModel
    let projectID: String
    let onChosen: () -> Void

    @State private var form: NewWorktreeForm?
    @State private var local: [NewSessionBranch] = []
    @State private var remote: [NewSessionBranch] = []
    @State private var loadFailure: SessionFailure?
    @State private var reload = 0

    private var devicePlatform: Device.Platform { model.device?.platform ?? .linux }

    var body: some View {
        let project = model.world?.project(projectID)
        let validation = project.flatMap {
            form?.validation(in: $0, branches: allBranches, platform: devicePlatform)
        }
        List {
            if let project, let current = Binding($form) {
                Section {
                    Picker("", selection: current.mode) {
                        Text("New branch").tag(NewWorktreeForm.Mode.newBranch)
                        Text("Existing branch").tag(NewWorktreeForm.Mode.existingBranch)
                    }
                    .pickerStyle(.segmented)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
                fields(project, current.wrappedValue, issue: validation?.issue)
            }
            if let loadFailure {
                Section {
                    FailureLine(failure: loadFailure)
                        .listRowBackground(Color.clear)
                    Button("Retry") { reload += 1 }
                }
            }
        }
        .coveSheetList()
        .disabled(model.device?.online != true)
        .navigationTitle("New Worktree")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    guard let fresh = validation?.fresh else { return }
                    model.choose(.fresh(projectID: projectID, fresh))
                    onChosen()
                }
                .tint(CoveTheme.Colors.text)
                .disabled(validation?.fresh == nil || model.device?.online != true)
            }
        }
        .task(id: reload) {
            guard let project, form == nil else { return }
            loadFailure = nil
            do {
                let branches = try await model.branches(of: project)
                guard !Task.isCancelled else { return }
                (local, remote) = branches
                form = model.newWorktreeForm(for: project, branches: allBranches)
            } catch {
                guard !Task.isCancelled else { return }
                loadFailure = SessionFailure(
                    action: .loadBranches, error: error, machine: model.machineName(for: project.deviceID))
            }
        }
    }

    private var allBranches: [NewSessionBranch] {
        local + remote
    }

    @ViewBuilder
    private func fields(_ project: NewSessionProject, _ form: NewWorktreeForm, issue: NewWorktreeForm.Issue?)
        -> some View
    {
        Section {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Text("Name")
                input("Name", value: form.name, error: issue?.nameMessage) { self.form?.setName($0) }
                Button {
                    self.form?.setName(
                        model.nextWorktreeName(
                            for: project, branches: allBranches, excluding: form.trimmedName))
                } label: {
                    Text("Another").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.borderless)
                .foregroundStyle(CoveTheme.Colors.text)
            }
            .listRowInsets(.vertical, CoveTheme.Space.tight)
            switch form.mode {
            case .newBranch:
                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                    Text("New branch name")
                    input("New branch name", value: form.newBranch, error: issue?.branchMessage) {
                        self.form?.setNewBranch($0)
                    }
                }
                .listRowInsets(.vertical, CoveTheme.Space.tight)
                branchRow(String(localized: "Based on"), value: form.base, busyCheckedOut: false) {
                    self.form?.base = $0
                }
            case .existingBranch:
                branchRow(
                    String(localized: "Branch"), value: form.existingBranch(in: allBranches), busyCheckedOut: true
                ) {
                    self.form?.existing = $0
                }
            }
        } footer: {
            if let path = NewSessionRules.freshPath(project, name: form.trimmedName, platform: devicePlatform) {
                Text(verbatim: path)
                    .font(CoveTheme.Typography.code)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
    }

    private func input(
        _ label: LocalizedStringKey, value: String, error: String?,
        edit: @escaping @MainActor @Sendable (String) -> Void
    ) -> some View {
        VStack(alignment: .trailing, spacing: CoveTheme.Space.tight) {
            TextField("", text: Binding(get: { value }, set: edit))
                .multilineTextAlignment(.trailing)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(.horizontal, CoveTheme.Space.s1)
                .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                .overlay {
                    if error != nil {
                        RoundedRectangle(cornerRadius: CoveTheme.Radius.field)
                            .strokeBorder(CoveTheme.Colors.err, lineWidth: CoveTheme.Size.stroke)
                            .allowsHitTesting(false)
                    }
                }
                .accessibilityLabel(Text(label))
                .accessibilityHint(Text(verbatim: error ?? ""))
            if let error {
                Text(verbatim: error)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.err)
                    .fixedSize(horizontal: false, vertical: true)
                    // motion: Error appearing
                    .transition(.opacity)
            }
        }
        .errorMotion(error != nil)
    }

    /// The whole row opens the native menu. Busy branches can be bases but cannot be checked out twice.
    private func branchRow(
        _ title: String, value: String?, busyCheckedOut: Bool, onPick: @escaping (String) -> Void
    ) -> some View {
        Menu {
            branchItems(local, value: value, busyCheckedOut: busyCheckedOut, onPick: onPick)
            if !remote.isEmpty {
                Section("Remote") {
                    branchItems(remote, value: value, busyCheckedOut: busyCheckedOut, onPick: onPick)
                }
            }
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(title).foregroundStyle(CoveTheme.Colors.text)
                Spacer(minLength: CoveTheme.Space.s1)
                Text(value ?? "")
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Image(systemName: "chevron.up.chevron.down")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .listRowInsets(.vertical, 0)
        .accessibilityLabel(title)
        .accessibilityValue(value ?? "")
    }

    private func branchItems(
        _ branches: [NewSessionBranch],
        value: String?,
        busyCheckedOut: Bool,
        onPick: @escaping (String) -> Void
    ) -> some View {
        ForEach(branches) { branch in
            let busy = busyCheckedOut && branch.checkedOutIn != nil
            Button {
                onPick(branch.name)
            } label: {
                if branch.name == value {
                    Label(branch.name, systemImage: "checkmark")
                } else {
                    Text(branch.name)
                }
                if busy, let place = branch.checkedOutIn {
                    Text("In \(place)")
                }
            }
            .disabled(busy)
        }
    }
}

extension NewWorktreeForm.Issue {
    fileprivate var nameMessage: String? {
        switch self {
        case .invalidName: Self.characters
        case .taken(let name): String(localized: "A worktree named \(name) already exists")
        default: nil
        }
    }

    fileprivate var branchMessage: String? {
        switch self {
        case .invalidBranch: Self.characters
        case .exists(let name): String(localized: "Branch \(name) already exists")
        default: nil
        }
    }

    fileprivate static var characters: String { String(localized: "Use only lowercase letters, digits, - and _") }
}

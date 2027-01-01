import CoveKit
import SwiftUI

/// The same selection under both choices of main session.
struct TopicRepositorySection: View {
    let form: TopicFormModel
    private var model: TopicRepositories { form.repositories }

    var body: some View {
        Section("Repositories") {
            ForEach(model.rows, id: \.rowID) { row in
                RepositoryLabel(name: row.name, detail: "\(row.deviceName) · \(row.path)")
                    .accessibilityIdentifier("topic-selected-\(row.rowID)")
                    .removeAction(row, in: model)
            }
            NavigationLink {
                TopicRepositoryPicker(model: model, form: form)
            } label: {
                Label("Add Repository", systemImage: "plus").foregroundStyle(
                    CoveTheme.Colors.text, CoveTheme.Colors.text3)
            }
            .accessibilityIdentifier("topic-add-repository")
        }
    }
}

/// Opened from a card or the topic tree. Only the home goes to Files.
struct TopicRepositoriesView: View {
    @State var model: TopicRepositories
    @State private var folder: SessionDirectory?
    @State private var adding = false

    var body: some View {
        List {
            if let failure = model.failure {
                FailureLine(failure: failure).listRowBackground(Color.clear)
            }
            Section {
                if let home = model.topic?.home { mainRepository(home) }
                ForEach(model.rows, id: \.rowID) { row in
                    NavigationLink {
                        RepositoryNote(model: model, row: row, text: row.note ?? "")
                    } label: {
                        RepositoryLabel(name: row.name, detail: subtitle(row))
                    }
                    .accessibilityIdentifier("topic-repository-\(row.rowID)")
                    .removeAction(row, in: model)
                }
            }
        }
        .disabled(model.saving)
        .listStyle(.insetGrouped)
        .navigationTitle("Repositories")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Add Repository", systemImage: "plus") { adding = true }
                    .disabled(model.saving || model.topic == nil)
            }
        }
        .navigationDestination(isPresented: $adding) { TopicRepositoryPicker(model: model) }
        .navigationDestination(item: $folder) { DirectoryPage(folder: $0) }
    }

    private func mainRepository(_ home: TopicHome) -> some View {
        let enabled = home.ready && home.path != nil && home.files != nil && model.online(home.device)
        return Button {
            folder = model.files()
        } label: {
            HStack {
                RepositoryLabel(
                    name: String(localized: "Main Repository"),
                    detail: home.ready ? device(home.deviceName, home.device) : String(localized: "Not created yet"),
                    symbol: "house")
                if enabled { ListChevron(open: false) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .disabled(!enabled)
        .accessibilityIdentifier("topic-home")
    }

    private func device(_ name: String, _ id: String) -> String {
        model.online(id) ? name : String(localized: "\(name) is offline")
    }

    private func subtitle(_ row: TopicRepo) -> String {
        let whereItIs = row.removed ? String(localized: "Removed") : device(row.deviceName, row.device)
        return [whereItIs, row.note].compactMap { $0 }.joined(separator: " · ")
    }
}

private struct RepositoryLabel: View {
    let name: String
    let detail: String
    var symbol = "folder"
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name).foregroundStyle(CoveTheme.Colors.text)
                Text(verbatim: detail)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .font(CoveTheme.Typography.footnote)
            }
            .lineLimit(type.isAccessibilitySize ? nil : 1)
            .truncationMode(.middle)
        } icon: {
            Image(systemName: symbol).foregroundStyle(CoveTheme.Colors.text3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

extension View {
    fileprivate func removeAction(_ row: TopicRepo, in model: TopicRepositories) -> some View {
        swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Remove", systemImage: "minus.circle") {
                Task { await model.change(.remove(row)) }
            }
            .tint(CoveTheme.Colors.err)
        }
    }
}

private struct RepositoryNote: View {
    let model: TopicRepositories
    let row: TopicRepo
    @State var text: String
    @FocusState private var editing: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section("What it is for") {
                TextField("", text: $text, axis: .vertical)
                    .accessibilityLabel("What it is for")
                    .accessibilityIdentifier("topic-repository-note")
                    .focused($editing)
            }
            if let failure = model.failure {
                FailureLine(failure: failure).listRowBackground(Color.clear)
            }
        }
        .disabled(model.saving)
        .navigationTitle(model.rows.first { $0.rowID == row.rowID }?.name ?? row.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    Task {
                        if await model.change(.note(row, text)) { dismiss() }
                    }
                }
                .disabled(model.saving || !model.fitsNote(text))
            }
        }
        .onAppear {
            model.failure = nil
            editing = true
        }
    }
}

/// Each tap applies immediately. Both Done and Back return to the page that opened the picker.
private struct TopicRepositoryPicker: View {
    let model: TopicRepositories
    var form: TopicFormModel? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var importer: NewSessionModel?
    @State private var browser = ImportFolderBrowser()

    var body: some View {
        Group {
            if let importer {
                ImportProjectView(
                    model: importer, browser: $browser,
                    onChosen: { project in
                        if let device = importer.device {
                            let row = TopicRepo(project: project, on: device)
                            Task { await model.change(.add(row)) }
                        }
                        self.importer = nil
                    }, onBack: { self.importer = nil }
                )
                .id(browser.location)
                .navigationBarBackButtonHidden()
                .toolbar {
                    if browser.location == .thisPC {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Back", systemImage: "chevron.backward") { self.importer = nil }
                        }
                    }
                }
            } else {
                projects
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    private var projects: some View {
        List {
            if let failure = model.failure {
                FailureLine(failure: failure).listRowBackground(Color.clear)
            }
            if let form {
                TopicDomainPicker(
                    domains: form.repositoryDomains, domainID: model.domain?.id, choose: form.chooseRepositoryDomain)
            }
            if let world = model.world {
                ForEach(world.devices) { device in
                    Section {
                        ForEach(world.projects(on: device.deviceID)) { project in
                            choice(TopicRepo(project: project, on: device))
                        }
                        Button {
                            browser = ImportFolderBrowser()
                            importer = model.importer(on: device.deviceID)
                        } label: {
                            HStack {
                                Label("Import Project…", systemImage: "folder.badge.plus")
                                    .foregroundStyle(CoveTheme.Colors.text, CoveTheme.Colors.text3)
                                Spacer()
                                ListChevron(open: false)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.coveLabelRow)
                        .accessibilityIdentifier("topic-import-\(device.deviceID)")
                        .disabled(!device.online || model.full)
                    } header: {
                        let hardware = Hardware(
                            name: device.deviceName, platform: device.platform.rawValue,
                            model: model.domain?.devices[device.deviceID]?.model)
                        Label(
                            device.online ? device.deviceName : String(localized: "\(device.deviceName) is offline"),
                            systemImage: hardware.symbol)
                    }
                }
            }
        }
        .disabled(model.saving)
        .listStyle(.insetGrouped)
        .navigationTitle("Add Repository")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Done") { dismiss() }
                    .accessibilityIdentifier("topic-repositories-done")
            }
        }
    }

    private func choice(_ row: TopicRepo) -> some View {
        let selected = model.rows.contains { $0.rowID == row.rowID }
        return Button {
            Task { await model.change(selected ? .remove(row) : .add(row)) }
        } label: {
            HStack {
                RepositoryLabel(name: row.name, detail: row.path)
                if selected { Image(systemName: "checkmark") }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveLabelRow)
        .accessibilityIdentifier("topic-choice-\(row.rowID)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .disabled(!selected && model.full)
    }
}

/// Repository choices, like a topic's first message, belong to the chosen domain.
struct TopicDomainPicker: View {
    let domains: [DomainModel]
    let domainID: String?
    let choose: (String) -> Void

    var body: some View {
        if domains.count > 1 {
            Section {
                Picker(
                    "Domain",
                    selection: Binding(get: { domainID }, set: { if let id = $0 { choose(id) } })
                ) {
                    ForEach(domains) { Text(verbatim: $0.record.name).tag(String?.some($0.id)) }
                }
            }
        }
    }
}

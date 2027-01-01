import CoveKit
import SwiftUI

/// A plugin's settings: the plugin says which there are, Cove draws them. Saving starts it again.
struct PluginSettingsSheet: View {
    let plugin: Plugin

    @Environment(\.dismiss) private var dismiss
    @State private var form: PluginSettingsForm

    init(coordinator: AppCoordinator, domain: DomainModel, plugin: Plugin) {
        self.plugin = plugin
        _form = State(
            initialValue: PluginSettingsForm(
                coordinator: coordinator, domain: domain, plugin: plugin.id, account: plugin.owner))
    }

    var body: some View {
        PluginSheet(
            title: Text("\(plugin.owner == nil ? plugin.name : plugin.account?.name ?? plugin.name) Settings"),
            action: "Save", ready: form.canSave, busy: form.isSaving,
            changed: form.hasChanges, submit: { Task { if await form.save() { dismiss() } } }
        ) {
            ForEach(form.fields, id: \.key) { PluginSettingField(form: form, field: $0) }.disabled(form.isSaving)
            if let failure = form.failure {
                Section {
                    FailureLine(
                        sentence: failure.sentence(
                            form.isLoaded
                                ? String(localized: "Couldn't save the settings")
                                : String(localized: "Couldn't load the plugin")),
                        details: failure.details)
                }
                .listRowBackground(Color.clear)
            } else if !form.isLoaded {
                Section { ProgressView().frame(maxWidth: .infinity) }.listRowBackground(Color.clear)
            }
        }
        .task { await form.load() }
    }
}

private struct PluginSettingField: View {
    let form: PluginSettingsForm
    let field: PluginConfigField

    /// With more choices than this a menu gets long: they have a page of their own (modules §3).
    private static let menuMax = 5

    var body: some View {
        let choices = form.choices(field.key)
        let text = Binding {
            form.text(field.key)
        } set: {
            form.set(field.key, text: $0)
        }
        switch field.type {
        case .switch:
            Toggle(
                field.label,
                isOn: Binding {
                    form.isOn(field.key)
                } set: {
                    form.set(field.key, on: $0)
                })
        case .list where choices.isEmpty:
            Section {
                TextField("", text: lines, axis: .vertical)
                    .lineLimit(3...)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityLabel(field.label)
            } header: {
                Text(verbatim: field.label).textCase(nil)
            }
        case .list:
            NavigationLink {
                PluginChoices(form: form, field: field)
            } label: {
                let chosen = choices.filter { form.list(field.key).contains($0.value) }.map(\.label)
                LabeledContent {
                    if chosen.isEmpty {
                        Text("None")
                    } else {
                        Text(verbatim: chosen.joined(separator: String(localized: "plugin.comma"))).lineLimit(1)
                    }
                } label: {
                    Text(verbatim: field.label)
                }
            }
        case .select where choices.count > Self.menuMax:
            picker(text, choices).pickerStyle(.navigationLink)
        case .select where !choices.isEmpty:
            picker(text, choices).pickerStyle(.menu).tint(CoveTheme.Colors.text2)
        default:
            PluginTextRow(label: field.label, text: text)
        }
    }

    private var lines: Binding<String> {
        Binding {
            form.list(field.key).joined(separator: "\n")
        } set: {
            form.set(field.key, lines: $0)
        }
    }

    private func picker(_ text: Binding<String>, _ choices: [PluginOption]) -> some View {
        Picker(selection: text) {
            if text.wrappedValue.isEmpty { Text("None").tag("") }
            ForEach(choices, id: \.value) { Text(verbatim: $0.label).tag($0.value) }
        } label: {
            Text(verbatim: field.label)
        }
    }
}

/// The choices of a list, any number of them checked.
private struct PluginChoices: View {
    let form: PluginSettingsForm
    let field: PluginConfigField

    var body: some View {
        List(form.choices(field.key), id: \.value) { choice in
            let chosen = form.list(field.key).contains(choice.value)
            Button {
                form.toggle(choice.value, in: field.key)
            } label: {
                HStack {
                    Text(verbatim: choice.label).foregroundStyle(CoveTheme.Colors.text)
                    Spacer()
                    if chosen {
                        Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.text).accessibilityHidden(true)
                    }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.coveLabelRow)
            .accessibilityAddTraits(chosen ? .isSelected : [])
        }
        .navigationTitle(Text(verbatim: field.label))
        .navigationBarTitleDisplayMode(.inline)
    }
}

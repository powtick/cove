import CoveKit
import SwiftUI

struct PluginTrial: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let id: String
    let tool: PluginTool
    @State private var form: PluginTrialForm
    @State private var chosen: String?
    @State private var confirm = false
    @State private var confirmingAccount: String?
    @State private var busy = false
    @State private var failure: PluginFailure?
    @State private var result: PluginToolResult?
    init(coordinator: AppCoordinator, domain: DomainModel, id: String, tool: PluginTool) {
        self.coordinator = coordinator
        self.domain = domain
        self.id = id
        self.tool = tool
        _form = State(initialValue: PluginTrialForm(tool: tool))
    }
    private var plugin: Plugin? { domain.plugins.items[id] }
    private var accounts: [Plugin.Account] { plugin?.availableAccounts ?? [] }
    private var member: Plugin.Account? { accounts.count == 1 ? accounts.first : accounts.first { $0.id == chosen } }
    private var ready: Bool {
        domain.isReachable && !busy && form.parsed != nil
            && (plugin?.accounts == nil ? plugin?.state == .running : member?.state == .running)
    }
    var body: some View {
        Form {
            Section {
                Text(verbatim: tool.description)
                ForEach(form.fields, id: \.name) { field in
                    VStack(alignment: .leading) {
                        Text(verbatim: field.name).font(CoveTheme.Typography.footnote.monospaced())
                        if !field.detail.isEmpty {
                            Text(verbatim: field.detail).foregroundStyle(CoveTheme.Colors.text2)
                        }
                    }
                }
            }
            if form.canTry {
                Section("Arguments") {
                    if accounts.count > 1 {
                        PluginAccountMenu(accounts: accounts, value: chosen, required: true) {
                            chosen = $0
                            result = nil
                        }
                    }
                    TextEditor(text: $form.arguments).font(CoveTheme.Typography.body.monospaced())
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                        .frame(minHeight: CoveTheme.Size.row * 3).accessibilityLabel("Arguments")
                }.disabled(busy)
                Section {
                    Button("Try") {
                        if tool.access == .read {
                            run()
                        } else {
                            confirmingAccount = member?.id
                            confirm = true
                        }
                    }.disabled(!ready)
                        .accessibilityIdentifier("plugin-try")
                    if busy { ProgressView() }
                }
            }
            if let failure {
                FailureLine(sentence: failure.sentence(String(localized: "plugin.tryError")), details: failure.details)
            }
            if let result {
                Section {
                    ForEach(result.content.indices, id: \.self) { i in
                        switch result.content[i] {
                        case .text(let text):
                            Text(verbatim: text).textSelection(.enabled).foregroundStyle(
                                result.isError == true ? CoveTheme.Colors.err : CoveTheme.Colors.text)
                        case .image(let image):
                            if let data = Data(base64Encoded: image.data), let picture = UIImage(data: data) {
                                Image(uiImage: picture).resizable().scaledToFit()
                            }
                        case .unknown: EmptyView()
                        }
                    }
                }
            }
        }
        .navigationTitle(tool.title)
        .navigationBarTitleDisplayMode(.inline)
        .alert("Try “\(tool.title)”?", isPresented: $confirm) {
            Button("Try") { if confirmingAccount == member?.id { run() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This really does it")
        }
    }
    private func run() {
        guard ready, let arguments = form.parsed else { return }
        let account = member?.id
        busy = true
        result = nil
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) {
                result = try await coordinator.tryPluginTool(
                    id, account: account, tool: tool.name, arguments: arguments, in: domain)
            } catch { failure = error }
        }
    }
}

struct PluginLogPage: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let id: String
    @State private var lines: [PluginLogsResult.Line]?
    @State private var failure: PluginFailure?
    var body: some View {
        List {
            if let failure {
                FailureLine(sentence: failure.sentence(String(localized: "plugin.logError")), details: failure.details)
            } else if let lines {
                if lines.isEmpty { Text("The log is empty") }
                ForEach(lines.indices, id: \.self) { i in
                    let line = lines[i]
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Text(verbatim: [line.clock, line.account].compactMap { $0 }.joined(separator: " · "))
                            .foregroundStyle(CoveTheme.Colors.text2)
                        Text(verbatim: line.text).textSelection(.enabled)
                    }.font(CoveTheme.Typography.footnote.monospaced())
                }
            } else {
                LoadingBarsView()
            }
        }.navigationTitle("Log").navigationBarTitleDisplayMode(.inline).task { await read() }.refreshable {
            await read()
        }
    }
    private func read() async {
        failure = nil
        do throws(PluginFailure) { lines = try await coordinator.pluginLogs(id, in: domain) } catch { failure = error }
    }
}

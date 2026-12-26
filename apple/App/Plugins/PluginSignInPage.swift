import CoveKit
import SwiftUI
import UIKit

/// Signing in to a plugin's service. The steps come with the plugin and are the same on every client: a form, a page
/// to open, a QR code. Cancel gives the sign-in up; going back leaves it to go on with. Signed in, it goes back.
struct PluginSignInPage: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let pluginID: String
    let overTabBar: Bool

    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var failure: PluginFailure?
    /// A sign-in was there: once it is gone, it is done or was given up elsewhere.
    @State private var begun = false

    private var plugin: Plugin? { domain.plugins.items[pluginID] }

    var body: some View {
        let login = plugin?.login
        Form {
            if let failure {
                Section {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't sign in")), details: failure.details)
                }
            }
            if let login, let reason = login.failure {
                Section { Text(Self.sentence(reason)).foregroundStyle(CoveTheme.Colors.err) }
                startOver
            } else if let login {
                if let error = login.error {
                    Section { Text(verbatim: error).foregroundStyle(CoveTheme.Colors.err) }
                }
                if let step = login.step {
                    PluginSignInStep(step: step, available: domain.isReachable && !busy) { values in
                        run { () async throws(PluginFailure) in
                            try await coordinator.answerPluginLogin(login, of: pluginID, values: values, in: domain)
                        }
                    }
                    .id(login.turn)
                } else {
                    waiting
                }
            } else if failure != nil {
                startOver
            } else {
                waiting
            }
        }
        .fadesUnderTabBar(overTabBar, ground: Color(uiColor: .systemGroupedBackground))
        .navigationTitle("Sign In to \(plugin?.name ?? "")")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let login {
                ToolbarItem(placement: .topBarTrailing) { Button("Cancel") { cancel(login) } }
            }
        }
        .onAppear {
            guard !begun else { return }
            if login == nil || login?.failure != nil { start() } else { begun = true }
        }
        // Nil while the list is being read again, which says nothing about the sign-in.
        .onChange(of: plugin.map { $0.login != nil }) { _, underWay in
            if underWay == true { begun = true } else if underWay == false, begun { dismiss() }
        }
    }

    private var waiting: some View {
        Section { ProgressView().frame(maxWidth: .infinity) }
            .listRowBackground(Color.clear)
    }

    private var startOver: some View {
        Section {
            WideButton(title: "Start Over", prominent: true, action: start).disabled(!domain.isReachable || busy)
        }
        .wideButtons()
    }

    private static func sentence(_ reason: PluginLogin.Failure) -> LocalizedStringKey {
        switch reason {
        case .otherAccount: "This is a different account"
        case .timedOut: "The sign-in timed out"
        default: "The sign-in was interrupted"
        }
    }

    private func start() {
        run { () async throws(PluginFailure) in try await coordinator.startPluginLogin(pluginID, in: domain) }
    }

    private func cancel(_ login: PluginLogin) {
        Task { try? await coordinator.cancelPluginLogin(login, of: pluginID, in: domain) }
        dismiss()
    }

    private func run(_ operation: @escaping () async throws(PluginFailure) -> Void) {
        guard !busy else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) { try await operation() } catch { failure = error }
        }
    }
}

/// What one step asks for. `answer` gets the fields' values by key; a page's pasted code is `code`.
private struct PluginSignInStep: View {
    let step: PluginLoginStep
    let available: Bool
    let answer: ([String: String]) -> Void

    @Environment(\.openURL) private var openURL
    @State private var values: [String: String] = [:]
    @FocusState private var typing: String?
    @State private var copied = false

    var body: some View {
        switch step {
        case .form(let form):
            Section {
                ForEach(form.fields, id: \.key) { field in
                    entry(field.label, key: field.key, secret: field.type == .password)
                }
            } header: {
                if let title = form.title { Text(verbatim: title).textCase(nil) }
            }
            signIn(ready: form.fields.allSatisfy { $0.required != true || !value($0.key).isEmpty })
        case .page(let page):
            if let code = page.code {
                Section("Enter this code on the page") {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Text(verbatim: code)
                            .font(CoveTheme.Typography.title2.monospaced())
                            .lineLimit(1)
                            .minimumScaleFactor(Self.codeShrinks)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        CopyButton(text: code, copied: $copied)
                    }
                }
            }
            if let url = URL(string: page.url) {
                Section { WideButton(title: "Open Page", prominent: page.paste == nil) { openURL(url) } }
                    .wideButtons()
            }
            if let label = page.paste {
                Section { entry(label, key: Self.pasted, secret: false) }
                signIn(ready: !value(Self.pasted).isEmpty)
            }
        case .qr(let qr):
            Section {
                QRCodeView(text: qr.content, label: "Sign-in QR code").frame(maxWidth: .infinity)
            } footer: {
                if let hint = qr.hint { Text(verbatim: hint) }
            }
        case .unknown:
            Section { Text("App update required") }
        }
    }

    private static let pasted = "code"
    /// A code stays in one piece at the largest text sizes.
    private static let codeShrinks: CGFloat = 0.5

    private func value(_ key: String) -> String {
        values[key, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func signIn(ready: Bool) -> some View {
        Section { WideButton(title: "Sign In", prominent: true) { answer(values) }.disabled(!available || !ready) }
            .wideButtons()
    }

    private func entry(_ label: String, key: String, secret: Bool) -> some View {
        let text = Binding {
            values[key, default: ""]
        } set: {
            values[key] = $0
        }
        return LabeledContent {
            Group {
                if secret { SecureField("", text: text) } else { TextField("", text: text) }
            }
            .focused($typing, equals: key)
            .accessibilityLabel(label)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .multilineTextAlignment(.trailing)
            .registrationField(invalid: false)
            .disabled(!available)
        } label: {
            Text(verbatim: label)
        }
        // The label is part of the field.
        .contentShape(.rect)
        .onTapGesture { typing = key }
    }
}

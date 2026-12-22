import CoveKit
import SwiftUI
import UIKit

/// The page of an agent being installed, updated or signed in to (`design/modules.md` §4 “Setups”): what the setup
/// writes, as text, and what a sign-in asks for. Done, it goes back by itself; failed, it stays with Close and Retry.
struct AgentSetupPage: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let deviceID: String
    let agentID: String
    @Binding var failure: SessionFailure?
    let retry: (AgentSetupKind) -> Void

    @Environment(\.dismiss) private var dismiss
    /// Only while the page is open: a sign-in's output is kept nowhere.
    @State private var text = ""

    private var device: Device? { domain.devices[deviceID] }
    private var agent: DeviceAgent? { device?.node?.agents.first { $0.agent == agentID } }
    private var setup: AgentSetup? { agent.flatMap { domain.agentSetups.setup(of: $0, on: deviceID) } }
    private var available: Bool { domain.isReachable && device?.nodeOnline == true }

    var body: some View {
        Form {
            if let agent, let setup {
                output(of: setup)
                if let failure { Section { FailureLine(failure: failure) } }
                if setup.state == .failed {
                    Section {
                        WideButton(title: "Retry", prominent: true) { retry(setup.kind) }.disabled(!available)
                        WideButton(title: "Close", prominent: false) { domain.agentSetups.close(agent, on: deviceID) }
                    }
                    .wideButtons()
                } else if setup.kind == .login, let session = setup.session {
                    SignInSections(
                        hint: domain.agentSetups.hint(for: session), pastesCode: setup.pastesCode,
                        available: available && setup.state == .running
                    ) { code in
                        try await coordinator.submitSetupCode(code, session: session, domainID: domain.id)
                    }
                }
            }
        }
        .navigationTitle(AgentDisplay.name(for: agentID, reported: agent?.name))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let setup, setup.state != .failed {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Stop") { stop(setup) }
                        .disabled(!available || setup.state == .stopping || setup.session == nil)
                }
            }
        }
        .task(id: setup?.session) {
            guard let setup, setup.state != .failed, let session = setup.session else { return }
            text = ""
            await coordinator.readSetup(session, domainID: domain.id) { text = $0 }
        }
        .onChange(of: setup == nil) { _, over in
            if over { dismiss() }
        }
    }

    @ViewBuilder private func output(of setup: AgentSetup) -> some View {
        let shown = setup.output.isEmpty ? text : setup.output
        let box = RoundedRectangle(cornerRadius: CoveTheme.Radius.menuTouch)
        if setup.state != .failed || !shown.isEmpty {
            Section {
                ScrollView {
                    Text(verbatim: shown)
                        .font(CoveTheme.Typography.code)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(CoveTheme.Space.codeX)
                }
                .defaultScrollAnchor(.bottom, for: .sizeChanges)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .frame(height: CoveTheme.Size.setupOutput)
                .background(CoveTheme.Colors.term, in: box)
                .overlay { box.strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline) }
                .clipShape(box)
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }

    private func stop(_ setup: AgentSetup) {
        guard let session = setup.session else { return }
        failure = nil
        Task {
            do {
                try await coordinator.stopSetup(
                    setup.kind, session: session, agent: agentID, deviceID: deviceID, domainID: domain.id)
            } catch {
                failure = SessionFailure(action: .stopBackground, error: error, machine: device?.name ?? "")
            }
        }
    }
}

/// What a sign-in asks for: the code to enter on the sign-in page, that page in this device's browser, and the code it
/// hands back.
private struct SignInSections: View {
    let hint: AgentLoginHint?
    let pastesCode: Bool
    let available: Bool
    let submit: (String) async throws -> Void

    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var pasted = ""
    @State private var sending = false
    @State private var copied: String?

    private var ready: Bool {
        available && !sending && !pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        if let code = hint?.code {
            Section("Enter this code on the sign-in page") {
                row {
                    Text(verbatim: code)
                        .font(CoveTheme.Typography.title2.monospaced())
                        .foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    PillButton(title: copied == code ? "Copied" : "Copy") { copy(code) }
                }
            }
        }
        if let link = hint?.link {
            Section {
                WideButton(title: "Open Sign-in Page", prominent: true) { openURL(link) }
                WideButton(title: copied == link.absoluteString ? "Copied" : "Copy Link", prominent: false) {
                    copy(link.absoluteString)
                }
            }
            .wideButtons()
        }
        if pastesCode {
            Section {
                row {
                    TextField("Paste authorization code", text: $pasted)  // design-lint: allow H13
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.send)
                        .onSubmit(send)
                    PillButton(title: "Submit", action: send).disabled(!ready)
                }
            }
        }
    }

    private func row(@ViewBuilder content: () -> some View) -> some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
        return layout(content).frame(minHeight: CoveTheme.Size.row)
    }

    private func send() {
        guard ready else { return }
        sending = true
        Task {
            defer { sending = false }
            // What did not reach the terminal stays in the field.
            if (try? await submit(pasted)) != nil { pasted = "" }
        }
    }

    private func copy(_ value: String) {
        UIPasteboard.general.string = value
        copied = value
        Task {
            try? await Task.sleep(for: .seconds(CoveTheme.Delay.copied))
            if copied == value { copied = nil }
        }
    }
}

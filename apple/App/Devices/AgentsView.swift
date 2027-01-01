import CoveKit
import SwiftUI

/// The “Agents” row on a node's page: how many are signed out, else not installed, else how many there are.
struct AgentsRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let device: Device

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var icon = CoveTheme.Size.icon

    private var summary: Text {
        let agents = device.node?.agents ?? []
        let out = agents.count(where: \.signedOut)
        let missing = agents.count { !$0.installed }
        if out > 0 { return Text("\(out) signed out") }
        return missing > 0 ? Text("\(missing) not installed") : Text("\(agents.count) agents")
    }

    var body: some View {
        NavigationLink {
            AgentsView(coordinator: coordinator, domain: domain, deviceID: device.id)
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Image("AgentBot").resizable().scaledToFit()
                    .frame(width: icon, height: icon)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .accessibilityHidden(true)
                let layout =
                    typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
                    : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
                layout {
                    Text("Agents")
                        .foregroundStyle(CoveTheme.Colors.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    summary
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
            }
        }
    }
}

/// A node's agents (`design/modules.md` §4): what each row offers, and one button for all there is to install or
/// update. A setup started on its own opens its page at once; started for all, each row opens its own.
struct AgentsView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let deviceID: String

    @State private var opened: String?
    @State private var failure: SessionFailure?

    private var device: Device? { domain.devices[deviceID] }
    private var agents: [DeviceAgent] { device?.node?.agents ?? [] }
    private var available: Bool { domain.isReachable && device?.nodeOnline == true }

    var body: some View {
        Form {
            Section("Agents") {
                ForEach(agents, id: \.agent) { agent in
                    AgentRow(
                        agent: agent,
                        setup: domain.agentSetups.setup(of: agent, on: deviceID),
                        available: available,
                        open: { opened = agent.agent },
                        start: { start($0, agent.agent, opening: true) }
                    )
                }
                if let failure { FailureLine(failure: failure) }
            }
            if let all = domain.agentSetups.all(agents, on: deviceID) {
                Section {
                    WideButton(title: title(for: all.map(\.kind)), prominent: true) {
                        for one in all { start(one.kind, one.agent, opening: false) }
                    }
                    .disabled(!available)
                }
                .wideButtons()
            }
        }
        .navigationTitle(device?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $opened) { agent in
            AgentSetupPage(
                coordinator: coordinator, domain: domain, deviceID: deviceID, agentID: agent, failure: $failure,
                retry: { start($0, agent, opening: false) })
        }
    }

    private func title(for kinds: [AgentSetupKind]) -> LocalizedStringKey {
        guard kinds.contains(.install) else { return "Update All" }
        return kinds.contains(.update) ? "Install & Update All" : "Install All"
    }

    private func start(_ kind: AgentSetupKind, _ agent: String, opening: Bool) {
        Task {
            failure = nil
            // In one step with the start below: the page is there only for an agent being set up.
            if opening { opened = agent }
            do {
                try await coordinator.startSetup(kind, agent: agent, deviceID: deviceID, domainID: domain.id)
            } catch {
                failure = SessionFailure(action: .setUpAgent(kind), error: error, machine: device?.name ?? "")
            }
        }
    }
}

/// One agent: its mark, name and version (old → new when a newer one is out), and at the end what it offers, or how
/// its setup is going, which opens the setup's page.
private struct AgentRow: View {
    let agent: DeviceAgent
    let setup: AgentSetup?
    let available: Bool
    let open: () -> Void
    let start: (AgentSetupKind) -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let setup {
            Button(action: open) {
                line {
                    HStack(spacing: CoveTheme.Space.buttonGap) {
                        Text(Self.word(for: setup))
                            .foregroundStyle(setup.state == .failed ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
                        Image(systemName: "chevron.right")
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.coveLabelRow)
        } else {
            line {
                if let state { Text(state).foregroundStyle(CoveTheme.Colors.text2) }
                if let offer = agent.offer {
                    PillButton(title: offer == .install ? "Install Agent" : "Update") { start(offer) }
                        .disabled(!available)
                }
                if agent.offersSignIn {
                    PillButton(title: "Sign In") { start(.login) }.disabled(!available)
                }
            }
        }
    }

    /// Nothing beside “Update”, nor when the node cannot tell.
    private var state: LocalizedStringKey? {
        guard agent.installed else { return "Not installed" }
        if agent.offer == .update { return nil }
        if agent.signedOut { return "Signed out" }
        return agent.offersSignIn ? nil : "Signed in"
    }

    private static func word(for setup: AgentSetup) -> LocalizedStringKey {
        switch (setup.kind, setup.state) {
        case (.install, .failed): "Install failed"
        case (.update, .failed): "Update failed"
        case (.login, .failed): "Sign-in failed"
        case (.install, _): "Installing"
        case (.update, _): "Updating"
        case (.login, _): "Waiting for sign-in"
        }
    }

    private func line(@ViewBuilder end: () -> some View) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(spacing: CoveTheme.Space.buttonGap))
        return HStack(spacing: CoveTheme.Space.s1) {
            AgentMarkView(agentID: agent.agent, size: CoveTheme.Size.mark)
                .opacity(agent.installed ? 1 : CoveTheme.Opacity.idle)
            layout {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: AgentDisplay.name(for: agent.agent, reported: agent.name))
                        .font(CoveTheme.Typography.body)
                        .foregroundStyle(CoveTheme.Colors.text)
                    if let version = agent.version, !version.isEmpty { versions(version) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                layout(end)
                    .font(CoveTheme.Typography.footnote)
                    .fixedSize(horizontal: !stacked, vertical: false)
            }
        }
        .frame(minHeight: CoveTheme.Size.row)
    }

    private func versions(_ version: String) -> some View {
        var text = AttributedString(version)
        text.foregroundColor = CoveTheme.Colors.text3
        if let latest = agent.latestVersion, setup?.kind != .login {
            var next = AttributedString(" → \(latest)")
            next.foregroundColor = CoveTheme.Colors.text
            text += next
        }
        return Text(text).font(CoveTheme.Typography.code).fixedSize(horizontal: false, vertical: true)
    }
}

/// A small action at the end of a row.
struct PillButton: View {
    let title: LocalizedStringKey
    let action: () -> Void

    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.send)
                .background(CoveTheme.Colors.fill2, in: Capsule())
                .opacity(isEnabled ? 1 : CoveTheme.Opacity.disabled)
        }
        .buttonStyle(.covePill)
    }
}

/// A full-width action of the page; `prominent` for its main one.
struct WideButton: View {
    let title: LocalizedStringKey
    let prominent: Bool
    let action: () -> Void

    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(prominent ? CoveTheme.Typography.subheadlineSemibold : CoveTheme.Typography.subheadlineMedium)
                .foregroundStyle(prominent ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text)
                .multilineTextAlignment(.center)
                .padding(.horizontal, CoveTheme.Space.s2)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                .background(prominent ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2, in: Capsule())
                .opacity(isEnabled ? 1 : CoveTheme.Opacity.disabled)
        }
        .buttonStyle(.covePill)
    }
}

extension View {
    /// A form section of `WideButton`s: they stand on the page, not in a card.
    func wideButtons() -> some View {
        listRowInsets(EdgeInsets(top: CoveTheme.Space.tight, leading: 0, bottom: CoveTheme.Space.tight, trailing: 0))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

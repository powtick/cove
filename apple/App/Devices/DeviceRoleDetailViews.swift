import CoveKit
import SwiftUI

/// Node detail screen pushed from a Node row in `DevicesView` (`design/modules.md` §4).
struct NodeDetailView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel
    let deviceID: String

    @State private var errorMessage: String?

    private var device: Device? {
        domain.devices[deviceID]
    }

    var body: some View {
        Form {
            if let device {
                Section {
                    VStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: CoveActionCopy.platformSymbol(for: device.platform))
                            .font(CoveTheme.Typography.largeTitle)
                            .foregroundStyle(CoveTheme.Colors.text2)

                        DeviceNameRow(
                            coordinator: coordinator, domain: domain, device: device, errorMessage: $errorMessage)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .listRowBackground(Color.clear)

                if let errorMessage {
                    Section {
                        HStack(spacing: CoveTheme.Space.s1) {
                            StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                            Text(errorMessage)
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.err)
                        }
                    }
                }

                if domain.isReachable && device.nodeOnline, let resources = device.resources {
                    Section {
                        DeviceResourceStatusCard(
                            deviceName: nil,
                            resources: resources,
                            constants: domain.constants
                        )
                    }
                }

                if let outboxError = device.node?.outboxError {
                    Section {
                        HStack(spacing: CoveTheme.Space.s1) {
                            StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                            Text(
                                outboxError == .outboxDiskFull
                                    ? String(localized: "Node outbox disk is full")
                                    : String(localized: "Node outbox permission denied")
                            )
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.err)
                        }
                    }
                }

                if let node = device.node {
                    Section("Agents") {
                        ForEach(node.agents, id: \.agent) { agent in
                            HStack(spacing: CoveTheme.Space.s1) {
                                AgentMarkView(
                                    agentID: agent.agent,
                                    dotState: .none,
                                    size: CoveTheme.Size.mark,
                                    showDot: false
                                )
                                .opacity(agent.installed ? 1 : CoveTheme.Opacity.idle)

                                VStack(alignment: .leading, spacing: 0) {
                                    Text(verbatim: AgentDisplay.name(for: agent.agent, reported: agent.name))
                                        .font(CoveTheme.Typography.body)
                                        .foregroundStyle(
                                            agent.installed ? CoveTheme.Colors.text : CoveTheme.Colors.text3
                                        )
                                    if let ver = agent.version, !ver.isEmpty {
                                        Text(ver)
                                            .font(CoveTheme.Typography.code)
                                            .foregroundStyle(CoveTheme.Colors.text3)
                                    }
                                }

                                Spacer()

                                Text(agentStatusText(agent))
                                    .font(CoveTheme.Typography.footnote)
                                    .foregroundStyle(agentStatusColor(agent))
                            }
                            .frame(minHeight: CoveTheme.Size.row)
                        }
                    }

                    Section {
                        HStack {
                            Text("Node Version")
                                .foregroundStyle(CoveTheme.Colors.text)
                            Spacer()
                            DeviceUpdateBadge(domain: domain, target: node.update)
                            Text(node.version)
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    if !device.isHub {
                        RemoveNodeSection(coordinator: coordinator, domain: domain, device: device)
                    }
                }
            }
        }
        .navigationTitle("Node")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func agentStatusText(_ agent: DeviceAgent) -> String {
        if !agent.installed {
            return String(localized: "Not installed")
        }
        switch agent.login.state {
        case .ok: return String(localized: "Signed in")
        case .required: return String(localized: "Not signed in")
        case .expired: return String(localized: "Session expired")
        default: return String(localized: "Installed")
        }
    }

    private func agentStatusColor(_ agent: DeviceAgent) -> Color {
        if !agent.installed { return CoveTheme.Colors.text3 }
        if agent.login.state == .required || agent.login.state == .expired {
            return CoveTheme.Colors.wait
        }
        return CoveTheme.Colors.text3
    }
}

/// Client detail screen pushed from a Client row in `DevicesView` (`design/modules.md` §4).
struct ClientDetailView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel
    let deviceID: String
    let clientID: String

    @Environment(\.dismiss) private var dismiss
    @State private var confirmingRevoke = false
    @State private var isRevoking = false
    @State private var errorMessage: String?

    private var device: Device? {
        domain.devices[deviceID]
    }

    private var client: Client? {
        device?.clients.first(where: { $0.id == clientID })
    }

    var body: some View {
        Form {
            if let device, let client {
                Section {
                    VStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: CoveActionCopy.platformSymbol(for: device.platform))
                            .font(CoveTheme.Typography.largeTitle)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        HStack(spacing: CoveTheme.Space.s1) {
                            Text(device.name)
                                .font(CoveTheme.Typography.title2)
                                .foregroundStyle(CoveTheme.Colors.text)
                            if client.current {
                                PlaceTagView(text: String(localized: "This device"))
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .listRowBackground(Color.clear)

                if let errorMessage {
                    Section {
                        HStack(spacing: CoveTheme.Space.s1) {
                            StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                            Text(errorMessage)
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.err)
                        }
                    }
                }

                Section {
                    HStack {
                        Text("App Version")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        Text(client.appVersion)
                            .font(CoveTheme.Typography.code)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }

                    HStack {
                        Text("Paired")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        Text(CoveCopy.shortTime(iso: client.pairedAt.rawValue))
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }

                    if !client.current {
                        HStack {
                            Text("Last Seen")
                                .foregroundStyle(CoveTheme.Colors.text)
                            Spacer()
                            if client.online {
                                Text("Online")
                                    .font(CoveTheme.Typography.footnote)
                                    .foregroundStyle(CoveTheme.Colors.text3)
                            } else if let seen = client.lastSeenAt?.rawValue {
                                Text(CoveCopy.shortTime(iso: seen))
                                    .font(CoveTheme.Typography.footnote)
                                    .foregroundStyle(CoveTheme.Colors.text3)
                            } else {
                                Text("—")
                                    .font(CoveTheme.Typography.footnote)
                                    .foregroundStyle(CoveTheme.Colors.text3)
                            }
                        }
                    }
                }

                if !client.current && domain.isReachable {
                    Section {
                        Button("Revoke Pairing", role: .destructive) { confirmingRevoke = true }
                            .disabled(isRevoking)
                            .alert("Revoke pairing for \(device.name)?", isPresented: $confirmingRevoke) {
                                Button("Revoke Pairing", role: .destructive) { Task { await performRevoke() } }
                                Button("Cancel", role: .cancel) {}
                            } message: {
                                Text("\(device.name) will need to pair again")
                            }
                    }
                }
            }
        }
        .navigationTitle("Client")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func performRevoke() async {
        guard !isRevoking else { return }
        isRevoking = true
        errorMessage = nil
        defer { isRevoking = false }
        do {
            try await coordinator.revokeClient(domainID: domain.id, clientID: clientID)
            dismiss()
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
        }
    }
}

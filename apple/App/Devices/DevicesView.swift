import CoveKit
import SwiftUI

/// Devices module screen displaying one domain's vertical mobile topology (`design/modules.md` §4).
///
/// Switches `device_resources` to `live: true` (5s sampling) while mounted and back to `live: false` (60s) on exit.
struct DevicesView: View {
    @Bindable var coordinator: AppCoordinator
    let onJoinDomain: (() -> Void)?

    @State private var showJoinDomain = false
    @State private var addingNode = false
    @State private var pairingClient = false

    var body: some View {
        Group {
            if let domain = coordinator.appStore.currentDomain {
                domainTopologyList(domain)
                    .navigationDestination(isPresented: $addingNode) {
                        AddNodeView(coordinator: coordinator, domain: domain)
                    }
                    .navigationDestination(isPresented: $pairingClient) {
                        PairClientView(coordinator: coordinator, domain: domain)
                    }
            }
        }
        .navigationTitle("Devices")
        .navigationBarTitleDisplayMode(.inline)
        // Only the regular-width detail stack pushes here. The compact root owns Join across domain changes.
        .navigationDestination(isPresented: $showJoinDomain) {
            ConnectDomainView(coordinator: coordinator, showsBrand: false) { _ in showJoinDomain = false }
        }
    }

    private func domainTopologyList(_ domain: DomainModel) -> some View {
        let topology = DeviceTopology(devices: Array(domain.devices.values))
        let joinDomain = onJoinDomain ?? { showJoinDomain = true }
        return List {
            if let notice = domain.domainNotice {
                Section {
                    DomainNoticeBannerView(
                        domainName: domain.record.name,
                        notice: notice,
                        onRetry: { Task { await coordinator.retryDomain(id: domain.id) } },
                        onPairAgain: joinDomain
                    )
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
            }

            Section {
                NavigationLink {
                    HubDetailView(coordinator: coordinator, domain: domain)
                } label: {
                    hubCardRow(domain: domain, hubDevice: topology.hub)
                }
                .opacity(domain.isReachable ? 1 : CoveTheme.Opacity.idle)
            }

            topologyConnectorRow(connected: domain.isReachable)

            Section {
                if topology.nodes.isEmpty {
                    Text("No nodes connected")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text3)
                } else {
                    ForEach(topology.nodes, id: \.id) { device in
                        NavigationLink {
                            NodeDetailView(coordinator: coordinator, domain: domain, deviceID: device.id)
                        } label: {
                            nodeCardRow(domain: domain, device: device)
                        }
                        .opacity((domain.isReachable && device.nodeOnline) ? 1 : CoveTheme.Opacity.idle)
                    }
                }
            } header: {
                roleHeader("Nodes (\(topology.nodes.count))", action: "Add Node", enabled: domain.isReachable) {
                    addingNode = true
                }
            }

            topologyConnectorRow(connected: domain.isReachable)

            Section {
                if topology.clients.isEmpty {
                    Text("No clients paired")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text3)
                } else {
                    ForEach(topology.clients, id: \.client.id) { pair in
                        NavigationLink {
                            ClientDetailView(
                                coordinator: coordinator,
                                domain: domain,
                                deviceID: pair.device.id,
                                clientID: pair.client.id
                            )
                        } label: {
                            clientCardRow(device: pair.device, client: pair.client)
                        }
                        .opacity(domain.isReachable ? 1 : CoveTheme.Opacity.idle)
                    }
                }
            } header: {
                roleHeader("Clients (\(topology.clients.count))", action: "Pair Client", enabled: domain.isReachable) {
                    pairingClient = true
                }
            }
            if !coordinator.appStore.isMultiDomain {
                Section {
                    Button("Join Domain", action: joinDomain)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.win)
    }

    private func hubCardRow(domain: DomainModel, hubDevice: Device?) -> some View {
        let backupFailed = domain.isReachable && (domain.domainInfo?.backup.last.map { !$0.ok } ?? false)
        return VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(spacing: CoveTheme.Space.s1) {
                CoveLogoView(size: CoveTheme.Size.mark)
                Text(domain.record.name)
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)
                Spacer()
                DeviceUpdateBadge(domain: domain, target: domain.domainInfo?.update.round?.hub)
            }

            HStack(spacing: CoveTheme.Space.tight) {
                Image(systemName: CoveActionCopy.platformSymbol(for: hubDevice?.platform ?? .macos))
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(
                    hubDevice.map { String(localized: "Hub · \($0.name)") } ?? String(localized: "Hub")
                )
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
            }

            if backupFailed {
                HStack(spacing: CoveTheme.Space.tight) {
                    StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                    Text("Backup failed")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.err)
                }
            }
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    private func nodeCardRow(domain: DomainModel, device: Device) -> some View {
        let nodeOnline = domain.isReachable && device.nodeOnline
        let installedAgents = (device.node?.agents ?? []).filter(\.installed)
        return VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: CoveActionCopy.platformSymbol(for: device.platform))
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(device.name)
                    .font(CoveTheme.Typography.bodyMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                if device.local {
                    PlaceTagView(text: String(localized: "This device"))
                }
                Spacer(minLength: CoveTheme.Space.tight)
                if domain.isReachable, let state = device.node?.update,
                    device.nodeOnline || state == .failed || state == .updating
                {
                    DeviceUpdateBadge(domain: domain, target: state)
                } else if domain.isReachable && !device.nodeOnline {
                    HStack(spacing: CoveTheme.Space.tight) {
                        StatusDotView(state: .offline, size: CoveTheme.Size.dotSmall)
                        if let lastSeen = device.node?.lastSeenAt?.rawValue {
                            Text(String(localized: "Offline \(CoveCopy.shortTime(iso: lastSeen))"))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        } else {
                            Text("Offline")
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                }
            }

            if nodeOnline, let resources = device.resources {
                CompactResourceStripView(resources: resources, constants: domain.constants)
            }

            if nodeOnline && !installedAgents.isEmpty {
                HStack(spacing: CoveTheme.Space.s1) {
                    ForEach(installedAgents, id: \.agent) { agent in
                        let dimmed = agent.login.state == .required || agent.login.state == .expired
                        AgentMarkView(
                            agentID: agent.agent,
                            dotState: .none,
                            size: CoveTheme.Size.iconSm,
                            showDot: false
                        )
                        .opacity(dimmed ? CoveTheme.Opacity.idle : 1)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    installedAgents.map { AgentDisplay.name(for: $0.agent, reported: $0.name) }.joined(separator: ", "))
            }
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    private func clientCardRow(device: Device, client: Client) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: CoveActionCopy.platformSymbol(for: device.platform))
                .font(CoveTheme.Typography.body)
                .foregroundStyle(CoveTheme.Colors.text2)
            Text(device.name)
                .font(CoveTheme.Typography.body)
                .foregroundStyle(CoveTheme.Colors.text)
                .lineLimit(1)
            Spacer(minLength: CoveTheme.Space.s1)
            if client.current {
                PlaceTagView(text: String(localized: "This device"))
            } else if client.online {
                Text("Online")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else if let lastSeen = client.lastSeenAt?.rawValue {
                Text(CoveCopy.shortTime(iso: lastSeen))
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
        .frame(minHeight: CoveTheme.Size.row)
    }

    private func topologyConnectorRow(connected: Bool) -> some View {
        HStack {
            Spacer()
            VerticalTopologyLine()
                .stroke(
                    CoveTheme.Colors.lineStrong,
                    style: StrokeStyle(
                        lineWidth: CoveTheme.Size.stroke,
                        dash: connected ? [] : [CoveTheme.Space.tight, CoveTheme.Space.tight]
                    )
                )
                .frame(width: CoveTheme.Size.stroke, height: CoveTheme.Size.connectorHeight)
            Spacer()
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private func roleHeader(
        _ title: LocalizedStringKey, action: LocalizedStringKey, enabled: Bool, onTap: @escaping () -> Void
    ) -> some View {
        HStack {
            Text(title)
            Spacer()
            Button(action: onTap) {
                Image(systemName: "plus.circle")
                    .font(CoveTheme.Typography.body)
                    .frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.coveCircle)
            .disabled(!enabled)
            .accessibilityLabel(Text(action))
        }
    }
}

private struct VerticalTopologyLine: Shape {

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        return path
    }
}

import CoveKit
import SwiftUI
import UIKit

/// Hub detail screen pushed from the Hub card in `DevicesView` (`design/modules.md` §4).
struct HubDetailView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var errorMessage: String?
    @State private var confirmingLeave = false
    @State private var isLeaving = false

    private var hubDevice: Device? {
        domain.devices.values.first(where: \.isHub)
    }

    private var backupFailed: Bool {
        domain.isReachable && (domain.domainInfo?.backup.last.map { !$0.ok } ?? false)
    }

    private var backupLabel: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
        return layout {
            Text("Backup & Recovery Key")
                .foregroundStyle(CoveTheme.Colors.text)
            if !stacked { Spacer() }
            if backupFailed {
                HStack(spacing: CoveTheme.Space.tight) {
                    StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                    Text("Backup failed")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.err)
                }
            }
        }
    }

    var body: some View {
        Form {
            Section {
                VStack(spacing: CoveTheme.Space.s1) {
                    DomainLogoButton(coordinator: coordinator, domain: domain, errorMessage: $errorMessage)

                    DeviceNameRow(coordinator: coordinator, domain: domain, errorMessage: $errorMessage)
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

            if domain.isReachable, let device = hubDevice, let resources = device.resources {
                Section {
                    DeviceResourceStatusCard(
                        deviceName: device.name,
                        resources: resources,
                        constants: domain.constants
                    )
                }
            }

            Section {
                NavigationLink {
                    ModelServicesView(coordinator: coordinator, domain: domain)
                } label: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "brain")
                            .foregroundStyle(CoveTheme.Colors.text2)
                        Text("Model Services")
                        Spacer()
                        if !domain.services.isEmpty {
                            Text(domain.services.count, format: .number)
                                .foregroundStyle(CoveTheme.Colors.text2)
                        }
                    }
                }

                NavigationLink {
                    BackupSettingsView(coordinator: coordinator, domain: domain)
                } label: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "externaldrive.badge.timemachine")
                            .foregroundStyle(CoveTheme.Colors.text2)
                        backupLabel
                    }
                }

                NavigationLink {
                    ConnectionSettingsView(coordinator: coordinator, domain: domain)
                } label: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "network")
                            .foregroundStyle(CoveTheme.Colors.text2)
                        Text("Connection & Messages")
                            .foregroundStyle(CoveTheme.Colors.text)
                    }
                }
            }

            Section {
                HubVersionRow(coordinator: coordinator, domain: domain)

                if case .hubOutdated = domain.connectionState {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                        Text(
                            hubDevice.map { String(localized: "Run on \($0.name)") }
                                ?? String(localized: "Run on the hub device")
                        )
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)

                        CommandCopyRow(command: HubCommand.upgrade)
                    }
                }
            }

            Section {
                Button(role: .destructive) {
                    confirmingLeave = true
                } label: {
                    Text(String(localized: "Leave \(domain.record.name)"))
                }
                .buttonStyle(.coveTintedRow)
                .disabled(isLeaving)
                .alert("Leave “\(domain.record.name)”?", isPresented: $confirmingLeave) {
                    Button("Leave", role: .destructive) {
                        guard !isLeaving else { return }
                        isLeaving = true
                        Task { await coordinator.leaveDomain(domainID: domain.id) }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("You will need to pair again")
                }
            }
        }
        .navigationTitle("Hub")
        .navigationBarTitleDisplayMode(.inline)
    }
}

import CoveKit
import SwiftUI

struct DeviceUpdateBadge: View {
    let domain: DomainModel
    let target: UpdateTargetState?
    /// Why it failed, by the hub's name for it. Passed where the node is looked at on its own page.
    var error: String?

    private var failure: LocalizedStringKey {
        switch error {
        case "download_failed", "release_unavailable": "Couldn't download the update"
        case "signature_invalid": "Couldn't verify the update"
        case "rollback_start_failed", "update_unsupported": "Couldn't install the update"
        default: "Update failed"
        }
    }

    @ViewBuilder var body: some View {
        if domain.isReachable, let round = domain.domainInfo?.update.round, let target {
            let hideAt = round.hideSuccessAt(linger: CoveTheme.Delay.update)
            TimelineView(.explicit([Date.now, hideAt].compactMap { $0 })) { context in
                HStack(spacing: CoveTheme.Space.tight) {
                    switch round.badge(for: target, at: context.date, hideSuccessAt: hideAt) {
                    case .updating: Text("Updating")
                    case .done: Text("Updated")
                    case .failed:
                        StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                        Text(failure)
                    default: EmptyView()
                    }
                }
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
            }
        }
    }
}

struct HubVersionRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var confirming = false
    @State private var requestedVersion: String?
    @State private var sending = false
    @State private var failure: SessionFailure?

    private var update: DeviceUpdate {
        domain.isReachable ? DeviceUpdate(domain.domainInfo?.update) : .idle
    }

    private var checking: Bool {
        domain.isReachable && domain.domainInfo?.update.showChecking == true
    }

    var body: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout())
        layout {
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                Text(domain.domainInfo?.hubVersion ?? domain.hello?.hub.version ?? "—")
                    .font(CoveTheme.Typography.code)
                    .foregroundStyle(CoveTheme.Colors.text3)
                if checking {
                    Text("Checking")
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .fixedSize(horizontal: false, vertical: true)
                } else if domain.isReachable && domain.domainInfo?.update.showCheckFailure == true {
                    Text("Unable to check for updates")
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if !stacked { Spacer(minLength: CoveTheme.Space.s1) }
            switch update {
            case .idle:
                if !checking {
                    Button("Check for Updates") {
                        send {
                            try await coordinator.checkUpdates(domainID: domain.id)
                        }
                    }
                    .buttonStyle(.coveTintedWords)
                    .disabled(!domain.isReachable)
                }
            case .available(let version):
                let count = DeviceTopology(devices: Array(domain.devices.values)).pendingNodes(version: version)
                Button("Update All") {
                    requestedVersion = version
                    confirming = true
                }
                .buttonStyle(.coveTintedWords)
                .fontWeight(.semibold)
                .alert(
                    "Update all to \(version)?",
                    isPresented: $confirming, presenting: requestedVersion
                ) { requested in
                    Button("Update") {
                        send {
                            guard update == .available(version: requested) else { return }
                            try await coordinator.startUpdate(domainID: domain.id, version: requested)
                        }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: { requested in
                    if count > 0 {
                        Text("The hub and \(count) nodes will update to \(requested)")
                    } else {
                        Text("The hub will update to \(requested)")
                    }
                }
            case .running(let done, let total):
                if total == 0 { Text("Updating") } else { Text("Updating \(done)/\(total)").monospacedDigit() }
            case .failed(let count):
                Group {
                    if count == 0 { Text("Update failed") } else { Text("\(count) updates failed") }
                }.foregroundStyle(CoveTheme.Colors.text2)
                Button("Retry") {
                    send {
                        guard case .failed = update else { return }
                        try await coordinator.retryUpdate(domainID: domain.id)
                    }
                }
                .buttonStyle(.coveTintedWords)
            }
        }
        .tint(CoveTheme.Colors.accent)
        .disabled(sending)
        .onChange(of: update) {
            confirming = false
            requestedVersion = nil
            failure = nil
        }
        if let failure, domain.isReachable { FailureLine(failure: failure) }
    }

    private func send(_ action: @escaping @MainActor () async throws -> Void) {
        guard !sending else { return }
        sending = true
        failure = nil
        Task {
            defer { sending = false }
            do { try await action() } catch {
                failure = SessionFailure(action: .updateDevices, error: error, machine: domain.record.name)
            }
        }
    }
}

import CoveKit
import SwiftUI
import UIKit

/// First-run and “Join a Domain” surface (`design/modules.md` §5).
///
/// One path to a domain: paste or scan a `cove://connect` pairing link. The app probes the hub with
/// the link's pinned fingerprint, checks the hub id, exchanges the one-time code for this client's
/// credential, and connects. Pairing errors replace the status line; version gates replace the page.
struct ConnectDomainView: View {
    @Bindable var coordinator: AppCoordinator
    let showsBrand: Bool
    let initialLink: String?
    let onConnected: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var connectLink: String
    @State private var lastAttemptedLink: String?
    @State private var errorText: String?
    @State private var isConnecting = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var brandVisible = false
    @State private var copied = false
    @State private var rateLimitRemaining = 0
    @State private var gate: PairingVersionGate?

    init(
        coordinator: AppCoordinator,
        showsBrand: Bool = true,
        initialLink: String? = nil,
        onConnected: @escaping (String) -> Void
    ) {
        self.coordinator = coordinator
        self.showsBrand = showsBrand
        self.initialLink = initialLink
        self.onConnected = onConnected
        _connectLink = State(initialValue: initialLink ?? "")
    }

    var body: some View {
        Group {
            if let gate {
                PairingVersionGateView(
                    gate: gate,
                    appVersion: coordinator.appVersion,
                    onBack: { self.gate = nil },
                    onRetry: {
                        self.gate = nil
                        Task { await attempt(connectLink) }
                    },
                    onUpdateApp: coordinator.appUpdate.canOpenTestFlight
                        ? { Task { await AppUpdateOpener.openTestFlight() } } : nil
                )
            } else {
                connectPage
            }
        }
        .background(CoveTheme.Colors.win.ignoresSafeArea())
        .navigationTitle(String(localized: "Join a Domain"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(showsBrand ? .hidden : .visible, for: .navigationBar)
        .onChange(of: initialLink) { _, newValue in
            guard let newValue, !newValue.isEmpty, newValue != connectLink else { return }
            connectLink = newValue
        }
        .task(id: connectLink) {
            let link = connectLink.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !isConnecting, gate == nil, rateLimitRemaining == 0, link != lastAttemptedLink else { return }
            // Editing away and back counts as new input even if the intervening debounce is cancelled.
            lastAttemptedLink = nil
            errorText = nil
            guard !link.isEmpty else { return }
            // Debounce editing, but handle a link opened from outside the app immediately.
            if link != initialLink {
                try? await Task.sleep(for: .seconds(CoveTheme.Delay.load))
            }
            // Submit or Retry may already have finished while this task was waiting.
            guard !Task.isCancelled, link != lastAttemptedLink else { return }
            await attempt(link)
        }
        .pairingRateLimitCountdown(remaining: $rateLimitRemaining) { remaining in
            errorText = remaining == 0 ? nil : PairingFailureCopy.rateLimited(seconds: remaining)
        }
    }

    // MARK: Connect

    private var connectPage: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing: CoveTheme.Space.s2) {
                    Spacer(minLength: 0)
                    if showsBrand {
                        VStack(spacing: CoveTheme.Space.s2) {
                            CoveLogoView(size: CoveTheme.Size.hero)
                                .opacity(brandVisible ? 1 : 0)
                                .offset(y: brandVisible ? 0 : CoveTheme.Space.s1)
                                .onAppear {
                                    // motion: The brand mark on first launch
                                    withAnimation(reduceMotion ? nil : .easeOut(duration: CoveTheme.Motion.fast * 2)) {
                                        brandVisible = true
                                    }
                                }
                            Text("Cove")
                                .font(CoveTheme.Typography.headline)
                                .foregroundStyle(CoveTheme.Colors.text)
                        }
                        Spacer(minLength: 0)
                    }
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                        Text("Paste a pairing link to connect to your hub")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        pairingLinkField
                        if isConnecting {
                            Text("Connecting")
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text2)
                        } else if let errorText {
                            errorLine(errorText)
                                .textSelection(.enabled)
                        }
                        newHubRow
                    }
                    scanButton
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.bottom, CoveTheme.Space.s2)
                .frame(minHeight: bounds.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private var pairingLinkField: some View {
        let prompt = Text(verbatim: ConnectLink.prefix + "…").foregroundStyle(CoveTheme.Colors.text2)
        return TextField("", text: $connectLink, prompt: prompt)  // design-lint: allow H13
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .keyboardType(.URL)
            .font(CoveTheme.Typography.code)
            .foregroundStyle(CoveTheme.Colors.text)
            .submitLabel(.go)
            .disabled(isConnecting)
            .onSubmit {
                Task { await attempt(connectLink) }
            }
            .padding(.horizontal, CoveTheme.Space.s1Half)
            .frame(minHeight: CoveTheme.Size.field)
            .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.field))
            .accessibilityLabel("Pairing Link")
    }

    @ViewBuilder
    private func errorLine(_ text: String) -> some View {
        if text == unreachableCopy {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(text)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.err)
                Button {
                    Task { await attempt(connectLink) }
                } label: {
                    Text("Retry").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .buttonStyle(.plain)
            }
        } else {
            Text(text)
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.err)
        }
    }

    private var newHubRow: some View {
        let question = Text("No hub yet? Run")
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
        let command = HStack(spacing: CoveTheme.Space.s1) {
            Text(verbatim: HubCommand.setup)
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.text)
                .textSelection(.enabled)
            CopyButton(text: HubCommand.setup, copied: $copied, showsTitle: true)
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: CoveTheme.Space.s1) {
                question
                command
            }
            VStack(spacing: 0) {
                question
                command
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }

    private var scanButton: some View {
        NavigationLink {
            PairingScannerView(coordinator: coordinator, onConnected: onConnected)
        } label: {
            Label("Scan to Connect", systemImage: "qrcode.viewfinder")
                .font(CoveTheme.Typography.subheadlineMedium)
                .multilineTextAlignment(.center)
                .foregroundStyle(CoveTheme.Colors.onAccent)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                .background(CoveTheme.Colors.accent, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isConnecting)
        .opacity(isConnecting ? CoveTheme.Opacity.disabled : 1)
    }

    // MARK: Pairing

    @MainActor
    private func attempt(_ raw: String) async {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isConnecting, rateLimitRemaining == 0, gate == nil else { return }
        lastAttemptedLink = trimmed
        isConnecting = true
        errorText = nil
        defer { isConnecting = false }
        do {
            let outcome = try await coordinator.pairDomain(connectLink: trimmed)
            switch outcome {
            case .joined(let domainID), .alreadyJoined(let domainID):
                onConnected(domainID)
                dismiss()
            }
        } catch let failure as AppCoordinator.PairingFailure {
            apply(failure)
        } catch {
            errorText = unreachableCopy
        }
    }

    private func apply(_ failure: AppCoordinator.PairingFailure) {
        switch failure {
        case .newerLink:
            errorText = nil
            gate = .clientUpdate(minVersion: "")
        case .clientOutdated(let minVersion):
            errorText = nil
            gate = .clientUpdate(minVersion: minVersion)
        case .hubOutdated:
            errorText = nil
            gate = .hubUpdate
        case .rateLimited(let retryAfterS):
            rateLimitRemaining = max(1, retryAfterS ?? PairingRateLimit.defaultSeconds)
            errorText = PairingFailureCopy.rateLimited(seconds: rateLimitRemaining)
        default:
            errorText = PairingFailureCopy.line(for: failure)
        }
    }

    private var unreachableCopy: String {
        PairingFailureCopy.line(for: .unreachable)
    }
}

/// Lightweight Scheduled Tasks surface reachable from Session List (expanded in I3 / M2b).
struct TasksPlaceholderView: View {
    @Bindable var coordinator: AppCoordinator

    var body: some View {
        List {
            ForEach(coordinator.appStore.scopedDomains, id: \.id) { domain in
                Section(domain.record.name) {
                    let tasks = domain.tasks.values.sorted { $0.name < $1.name }
                    if tasks.isEmpty {
                        Text("Nothing recorded")
                            .font(CoveTheme.Typography.subheadline)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    } else {
                        ForEach(tasks, id: \.id) { task in
                            HStack(spacing: CoveTheme.Space.s1) {
                                Text(task.name)
                                    .foregroundStyle(CoveTheme.Colors.text)
                                Spacer()
                                if task.unseenFailure {
                                    StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Scheduled Tasks")
        .navigationBarTitleDisplayMode(.inline)
    }
}

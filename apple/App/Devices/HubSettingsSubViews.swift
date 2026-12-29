import CoveKit
import SwiftUI
import UIKit

/// Second-level Hub sub-page for backup history, immediate backup, and automatic backup settings (`modules.md` §4).
struct BackupSettingsView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel

    @State private var autoEnabled = true
    @State private var keepDaily = 7
    @State private var keepWeekly = 4
    @State private var pathDraft = ""
    @State private var initialized = false
    @State private var isSaving = false
    @State private var isTriggeringBackup = false
    @State private var errorMessage: String?

    private var backupSettings: BackupSettings? {
        domain.domainInfo?.settings.backup.value
    }

    private var backupState: Domain.Backup? {
        domain.domainInfo?.backup
    }

    private var backupUnknownNotice: UnknownRequestNotice? {
        guard let notice = coordinator.unknownRequest,
            notice.domainID == domain.id,
            notice.operation == .backupRun
        else { return nil }
        return notice
    }

    var body: some View {
        Form {
            if let notice = backupUnknownNotice {
                Section {
                    UnknownRequestBannerView(
                        notice: notice,
                        onCheckStatus: { Task { _ = await coordinator.checkUnknownRequest() } },
                        onDismiss: { coordinator.dismissUnknownRequest() }
                    )
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
            }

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

            if domain.isReachable {
                Section("Last Backup") {
                    lastBackupRow

                    HStack {
                        Text("Back Up Now")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        let running = isTriggeringBackup || (backupState?.running == true)
                        Button {
                            Task { await triggerBackup() }
                        } label: {
                            Text(running ? "Backing up" : "Back Up")
                                .font(CoveTheme.Typography.footnoteMedium)
                                .foregroundStyle(CoveTheme.Colors.onAccent)
                                .padding(.horizontal, CoveTheme.Space.s1Half)
                                .frame(minHeight: CoveTheme.Size.send)
                                .background(CoveTheme.Colors.accent, in: Capsule())
                                .opacity(running ? CoveTheme.Opacity.disabled : 1)
                        }
                        .buttonStyle(.covePill)
                        .disabled(running)
                    }
                }
            }

            if backupSettings != nil {
                Section("Automatic Backup") {
                    Toggle("Daily automatic backup", isOn: $autoEnabled)
                        .disabled(!domain.isReachable || isSaving)
                        .onChange(of: autoEnabled) { _, _ in
                            guard initialized else { return }
                            Task { await saveBackupSettings() }
                        }

                    Stepper(value: $keepDaily, in: 1...90) {
                        HStack {
                            Text("Keep daily backups")
                                .foregroundStyle(CoveTheme.Colors.text)
                            Spacer()
                            Text(String(localized: "\(keepDaily) days"))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .disabled(!domain.isReachable || isSaving)
                    .onChange(of: keepDaily) { _, _ in
                        guard initialized else { return }
                        Task { await saveBackupSettings() }
                    }

                    Stepper(value: $keepWeekly, in: 0...52) {
                        HStack {
                            Text("Keep weekly backups")
                                .foregroundStyle(CoveTheme.Colors.text)
                            Spacer()
                            Text(String(localized: "\(keepWeekly) weeks"))
                                .font(CoveTheme.Typography.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .disabled(!domain.isReachable || isSaving)
                    .onChange(of: keepWeekly) { _, _ in
                        guard initialized else { return }
                        Task { await saveBackupSettings() }
                    }

                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Text("Location")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        HStack(spacing: CoveTheme.Space.s1) {
                            TextField("", text: $pathDraft)
                                .font(CoveTheme.Typography.code)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .disabled(!domain.isReachable || isSaving)
                                .accessibilityLabel("Location")
                                .submitLabel(.done)
                                .onSubmit { Task { await saveBackupSettings() } }

                            if let current = backupSettings,
                                pathDraft.trimmingCharacters(in: .whitespacesAndNewlines) != current.path
                            {
                                Button("Save") {
                                    Task { await saveBackupSettings() }
                                }
                                .font(CoveTheme.Typography.footnoteMedium)
                                .foregroundStyle(CoveTheme.Colors.text)
                                .disabled(!domain.isReachable || isSaving)
                                .buttonStyle(.coveWords)
                            }
                        }
                    }
                }
            }

            if let method = domain.domainInfo?.recoveryMethod {
                Section("Recovery Key") {
                    HStack {
                        Text("Generated")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        Text(method == .passphrase ? "Passphrase" : "Random")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }
        }
        .navigationTitle(domain.record.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear(perform: syncFromDomain)
        .onChange(of: domain.domainInfo?.settings.backup) { _, _ in
            syncFromDomain()
        }
    }

    @ViewBuilder
    private var lastBackupRow: some View {
        if let last = backupState?.last {
            if last.ok {
                HStack {
                    Text(CoveCopy.shortTime(iso: last.at.rawValue))
                        .foregroundStyle(CoveTheme.Colors.text)
                    Spacer()
                    if let bytes = last.sizeBytes {
                        Text(TimeFormatter.fileSize(bytes: Int64(bytes)))
                            .font(CoveTheme.Typography.footnote)
                            .monospacedDigit()
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    HStack(spacing: CoveTheme.Space.tight) {
                        StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                        Text(
                            last.error.map { String(localized: "Failed: \($0)") }
                                ?? String(localized: "Backup failed")
                        )
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.err)
                    }
                    Text(CoveCopy.shortTime(iso: last.at.rawValue))
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
            }
        } else {
            Text("Never backed up")
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text3)
        }
    }

    private func syncFromDomain() {
        guard let settings = backupSettings else { return }
        initialized = false
        autoEnabled = settings.auto
        keepDaily = settings.keepDaily
        keepWeekly = settings.keepWeekly
        pathDraft = settings.path
        initialized = true
    }

    private func saveBackupSettings() async {
        let trimmedPath = pathDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPath.isEmpty else { return }
        let updated = BackupSettings(
            auto: autoEnabled,
            path: trimmedPath,
            keepDaily: keepDaily,
            keepWeekly: keepWeekly
        )
        guard updated != backupSettings else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        do {
            _ = try await coordinator.updateBackupSettings(domainID: domain.id, settings: updated)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
            syncFromDomain()
        }
    }

    private func triggerBackup() async {
        isTriggeringBackup = true
        errorMessage = nil
        defer { isTriggeringBackup = false }
        do {
            _ = try await coordinator.runBackup(domainID: domain.id)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
        }
    }
}

/// Second-level Hub sub-page for hub addresses, certificate fingerprint, and attachment limit.
struct ConnectionSettingsView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel

    @State private var attachmentMaxBytes = 500 * 1024 * 1024
    @State private var initialized = false
    @State private var isSaving = false
    @State private var copiedFingerprint = false
    @State private var errorMessage: String?

    private static let attachmentChoices: [(bytes: Int, label: String)] = [
        (100 * 1024 * 1024, "100 MB"),
        (250 * 1024 * 1024, "250 MB"),
        (500 * 1024 * 1024, "500 MB"),
        (1024 * 1024 * 1024, "1 GB"),
        (2 * 1024 * 1024 * 1024, "2 GB"),
    ]

    private var connectionSettings: ConnectionSettings? {
        domain.domainInfo?.settings.connection.value
    }

    var body: some View {
        Form {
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

            Section("Connection") {
                ForEach(domain.domainInfo?.addrs ?? domain.record.addresses, id: \.self) { addr in
                    Text(addr)
                        .font(CoveTheme.Typography.code)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                }

                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    HStack {
                        Text("Certificate Fingerprint")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        Spacer()
                        Button(copiedFingerprint ? "Copied" : "Copy") {
                            UIPasteboard.general.string = domain.record.fingerprint.base64
                            copiedFingerprint = true
                        }
                        .font(CoveTheme.Typography.footnoteMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .buttonStyle(.coveWords)
                    }
                    Text(domain.record.fingerprint.base64)
                        .font(CoveTheme.Typography.code)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .textSelection(.enabled)
                }

                if let install = domain.domainInfo?.install {
                    HStack {
                        Text("hub.install")
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        Text(install == .docker ? "Docker" : "Direct")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }

            if connectionSettings != nil {
                Section("Messages & Attachments") {
                    Picker("Max attachment size", selection: $attachmentMaxBytes) {
                        ForEach(Self.attachmentChoices, id: \.bytes) { choice in
                            Text(choice.label).tag(choice.bytes)
                        }
                        if !Self.attachmentChoices.contains(where: { $0.bytes == attachmentMaxBytes }) {
                            Text(TimeFormatter.fileSize(bytes: Int64(attachmentMaxBytes))).tag(attachmentMaxBytes)
                        }
                    }
                    .disabled(!domain.isReachable || isSaving)
                    .onChange(of: attachmentMaxBytes) { _, _ in
                        guard initialized else { return }
                        Task { await saveConnectionSettings() }
                    }
                }
            }
        }
        .navigationTitle(domain.record.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear(perform: syncFromDomain)
        .onChange(of: domain.domainInfo?.settings.connection) { _, _ in
            syncFromDomain()
        }
    }

    private func syncFromDomain() {
        guard let settings = connectionSettings else { return }
        initialized = false
        attachmentMaxBytes = settings.attachmentMaxBytes
        initialized = true
    }

    private func saveConnectionSettings() async {
        let updated = ConnectionSettings(attachmentMaxBytes: attachmentMaxBytes)
        guard updated != connectionSettings else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        do {
            _ = try await coordinator.updateConnectionSettings(domainID: domain.id, settings: updated)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
            syncFromDomain()
        }
    }
}

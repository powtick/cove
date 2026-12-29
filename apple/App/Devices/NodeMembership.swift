import CoveKit
import SwiftUI
import UIKit

struct AddNodeView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @State private var join: NodeCreateJoinResult?
    @State private var windows = false
    @State private var failure: SessionFailure?
    @State private var loading = false
    @State private var copied: String?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Form {
                if let join {
                    let command = windows ? (join.windowsCommand ?? join.command) : join.command
                    let expires = TimeFormatter.parseISO8601(join.expiresAt.rawValue) ?? context.date
                    let seconds = Int(expires.timeIntervalSince(context.date).rounded(.up))
                    Section("Install command") {
                        if seconds > 0 {
                            if join.windowsCommand != nil {
                                Picker("Install command", selection: $windows) {
                                    Text("macOS · Linux").tag(false)
                                    Text("Windows").tag(true)
                                }
                                .pickerStyle(.segmented)
                                .labelsHidden()
                            }
                            code(command)
                            code(join.token)
                                .accessibilityLabel("Join code")
                                .accessibilityValue(Text(verbatim: join.token))
                            LabeledContent("Expires in") {
                                Text(TimeFormatter.runTimer(seconds: seconds)).monospacedDigit()
                            }
                        } else {
                            Button("Expired · Regenerate") { Task { await generate() } }
                                .buttonStyle(.coveTintedRow)
                                .disabled(!domain.isReachable || loading)
                        }
                    }
                    if seconds > 0 {
                        Section {
                            copy("Copy Command", value: command)
                            copy("Copy Join Code", value: join.token)
                            ShareLink(item: command + "\n" + join.token) {
                                Label("Share", systemImage: "square.and.arrow.up")
                                    .frame(minHeight: CoveTheme.Size.hit)
                            }
                        }
                    }
                } else if let failure {
                    FailureLine(failure: failure)
                    Button("Retry") { Task { await generate() } }
                        .buttonStyle(.coveTintedRow)
                        .disabled(!domain.isReachable)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .tint(CoveTheme.Colors.accent)
        .navigationTitle("Add Node")
        .task { if join == nil && failure == nil { await generate() } }
        .task(id: copied) {
            guard copied != nil else { return }
            try? await Task.sleep(for: .seconds(CoveTheme.Delay.copied))
            if !Task.isCancelled { copied = nil }
        }
    }

    private func code(_ value: String) -> some View {
        Text(verbatim: value)
            .font(CoveTheme.Typography.code)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(CoveTheme.Space.s1)
            .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.item))
            .textSelection(.enabled)
    }

    private func copy(_ title: LocalizedStringKey, value: String) -> some View {
        Button {
            UIPasteboard.general.string = value
            copied = value
        } label: {
            Label(title, systemImage: copied == value ? "checkmark" : "doc.on.doc")
                .frame(minHeight: CoveTheme.Size.hit)
        }
        .buttonStyle(.coveTintedRow)
    }

    private func generate() async {
        guard !loading else { return }
        loading = true
        failure = nil
        copied = nil
        join = nil
        defer { loading = false }
        do { join = try await coordinator.createNodeJoin(domainID: domain.id) } catch {
            failure = SessionFailure(action: .addNode, error: error, machine: domain.record.name)
        }
    }
}

struct RemoveNodeSection: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let device: Device
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var sending = false
    @State private var failure: SessionFailure?

    var body: some View {
        Section {
            Button("Remove Node", role: .destructive) { confirming = true }
                .buttonStyle(.coveTintedRow)
                .disabled(!domain.isReachable || sending)
                .alert("Remove node “\(device.name)”?", isPresented: $confirming) {
                    Button("Remove", role: .destructive) {
                        guard !sending else { return }
                        sending = true
                        failure = nil
                        Task {
                            defer { sending = false }
                            do {
                                try await coordinator.removeNode(domainID: domain.id, deviceID: device.id)
                                dismiss()
                            } catch {
                                failure = SessionFailure(action: .removeNode, error: error, machine: device.name)
                            }
                        }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("A fresh install will be required to rejoin")
                }
            if let failure { FailureLine(failure: failure) }
        }
    }
}

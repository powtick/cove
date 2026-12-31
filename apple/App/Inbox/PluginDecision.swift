import CoveKit
import SwiftUI

/// A hub request has no agent permission scope. All text is literal, including URLs and Markdown.
struct PluginDecision: View {
    let item: InboxItem
    let inbox: InboxModel

    @Environment(\.dismiss) private var dismiss
    @State private var card: PluginApprovalResult?
    @State private var reason = ""
    @State private var failed = false
    @State private var sending = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                    Text(verbatim: item.title).foregroundStyle(CoveTheme.Colors.text2)
                    if let card {
                        Text(verbatim: [card.plugin, card.account].compactMap { $0 }.joined(separator: " · "))
                            .font(CoveTheme.Typography.footnote)
                        Text(verbatim: card.title).font(CoveTheme.Typography.headline)
                        Text(verbatim: card.body).fixedSize(horizontal: false, vertical: true)
                    } else if item.kind != .pending {
                        Text(verbatim: item.text)
                    } else if failed {
                        Text("Couldn't load the details").foregroundStyle(CoveTheme.Colors.err)
                    } else {
                        ProgressView()
                    }
                }
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(CoveTheme.Space.s2)
            }
            .navigationTitle("Plugins")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .safeAreaInset(edge: .bottom) {
                if card != nil {
                    VStack(spacing: CoveTheme.Space.s1) {
                        if failed && sending {
                            Text("The result is unknown. Check the service before taking any further action.")
                                .foregroundStyle(CoveTheme.Colors.err)
                        } else if failed {
                            Text("Couldn't send the answer").foregroundStyle(CoveTheme.Colors.err)
                        }
                        Text("Reason for declining (optional)")
                            .font(CoveTheme.Typography.footnote)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        TextField("", text: $reason, axis: .vertical)
                            .accessibilityLabel("Reason for declining (optional)")
                            .textFieldStyle(.roundedBorder)
                            .lineLimit(1...3)
                        HStack {
                            Button("Deny") { decide(false) }.buttonStyle(.bordered)
                            Spacer()
                            Button("Approve") { decide(true) }.buttonStyle(.borderedProminent)
                                .disabled(!reason.isEmpty)
                        }.controlSize(.large)
                    }
                    .disabled(sending)
                    .padding(CoveTheme.Space.s2)
                    .background(.bar)
                }
            }
        }
        .task {
            guard item.kind == .pending else { return }
            do { card = try await inbox.approval(for: item) } catch { failed = true }
        }
    }

    private func decide(_ allow: Bool) {
        guard !sending else { return }
        sending = true
        failed = false
        Task {
            do {
                try await inbox.answer(item, allow: allow, reason: reason)
                dismiss()
            } catch {
                failed = true
                sending = InboxModel.decisionUncertain(error)
            }
        }
    }
}

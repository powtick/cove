import CoveKit
import SwiftUI

struct PluginDecision: View {
    let item: InboxItem
    let coordinator: AppCoordinator
    let conversation: (ScopedSessionID) -> AnyView
    let onJump: () -> Void
    private var inbox: InboxModel { coordinator.inbox }

    @Environment(\.dismiss) private var dismiss
    @State private var card: PluginApprovalResult?
    @State private var reason = ""
    @State private var selections: [String: [String]] = [:]
    @State private var failed = false
    @State private var sending = false

    var body: some View {
        PluginCardSheet(
            item: item, coordinator: coordinator, plugin: card?.plugin, account: card?.account,
            title: card?.title ?? item.text, conversation: conversation, jump: onJump
        ) {
            if let card {
                PluginBlocks(blocks: card.blocks, selections: $selections)
            } else if item.kind != .pending {
                Text(verbatim: item.text)
            } else if failed {
                Text("Couldn't load the details").foregroundStyle(CoveTheme.Colors.err)
            } else {
                ProgressView()
            }
        } footer: {
            if let card {
                PluginOrigin(item: item, coordinator: coordinator, device: card.device, onJump: onJump)
                if failed && sending {
                    Text("The result is unknown. Check the service before taking any further action.").foregroundStyle(
                        CoveTheme.Colors.err)
                } else if failed {
                    Text("Couldn't send the answer").foregroundStyle(CoveTheme.Colors.err)
                }
                CardInput(label: "Or tell it what to change", text: $reason)
                HStack {
                    if !reason.isEmpty {
                        Button {
                            decide(false)
                        } label: {
                            Text("Return for changes").foregroundStyle(CoveTheme.Colors.onAccent).frame(
                                maxWidth: .infinity)
                        }.buttonStyle(.borderedProminent).tint(CoveTheme.Colors.accent)
                    } else {
                        Button {
                            decide(false)
                        } label: {
                            Text("Deny").foregroundStyle(CoveTheme.Colors.text).frame(maxWidth: .infinity)
                        }.buttonStyle(.bordered)
                        if card.understood {
                            Button {
                                decide(true)
                            } label: {
                                Text(verbatim: card.verb ?? String(localized: "Approve")).foregroundStyle(
                                    CoveTheme.Colors.onAccent
                                ).frame(
                                    maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent).tint(
                                card.danger == true ? CoveTheme.Colors.err : CoveTheme.Colors.accent
                            )
                            .disabled(!card.ready(selections))
                        }
                    }
                }.controlSize(.large).disabled(sending)
            }
        }
        .task {
            guard item.kind == .pending, card == nil else { return }
            do { card = try await inbox.approval(for: item) } catch { failed = true }
        }
    }

    private func decide(_ allow: Bool) {
        guard !sending, let card, !allow || card.ready(selections) else { return }
        sending = true
        failed = false
        Task {
            do {
                try await inbox.answer(item, allow: allow, reason: reason, card: card, selections: selections)
                dismiss()
            } catch {
                failed = true
                sending = InboxModel.decisionUncertain(error)
            }
        }
    }
}

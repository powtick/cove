import CoveKit
import SwiftUI

struct PluginDecision: View {
    let item: InboxItem
    let coordinator: AppCoordinator
    let conversation: (ScopedSessionID) -> AnyView
    let onJump: () -> Void
    private var inbox: InboxModel { coordinator.inbox }
    private var draft: CardDraft { inbox.draft(of: item) }
    private var reachable: Bool { coordinator.appStore.domain(id: item.id.domainID)?.isReachable == true }

    @Environment(\.dismiss) private var dismiss
    @State private var card: PluginApprovalResult?
    @State private var unread: PluginFailure?

    var body: some View {
        PluginCardSheet(
            item: item, coordinator: coordinator, plugin: card?.plugin, account: card?.account,
            title: card?.title ?? item.text, conversation: conversation, jump: onJump
        ) {
            if let card {
                PluginBlocks(blocks: card.blocks, selections: edited(\.selections)).disabled(draft.sending)
            } else if item.kind != .pending {
                Text(verbatim: item.text)
            } else if let unread {
                failure(unread.sentence(String(localized: "Couldn't load the details")), unread.details)
            } else {
                LoadingBarsView()
            }
        } footer: {
            if item.kind == .pending {
                PluginOrigin(item: item, coordinator: coordinator, device: card?.device, onJump: onJump)
                if let error = draft.failure {
                    failure(
                        draft.sending
                            ? String(localized: "Couldn't confirm the result, check the service first")
                            : error.sentence(String(localized: "Couldn't send the answer")), error.details)
                }
                // Keeps its room while the card is read, so nothing moves when it comes.
                answer.disabled(card == nil || draft.sending).opacity(card == nil ? 0 : 1)
                    .accessibilityHidden(card == nil)
            }
        }
        .onAppear { inbox.openCard(item) }
        // Read again once the hub is back; what was read stays until then.
        .task(id: reachable) {
            guard item.kind == .pending else { return }
            do throws(PluginFailure) {
                card = try await inbox.approval(for: item)
                unread = nil
            } catch {
                if !Task.isCancelled { unread = error }
            }
        }
    }

    private var answer: some View {
        VStack(spacing: CoveTheme.Space.s1) {
            CardInput(label: "Or tell it what to change", text: edited(\.reason))
            HStack {
                if draft.revision != nil {
                    Button {
                        decide(false)
                    } label: {
                        Text("Return for changes")
                            .foregroundStyle(label(CoveTheme.Colors.onAccent, enabled: !draft.sending))
                            .frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).tint(CoveTheme.Colors.accent)
                } else {
                    Button {
                        decide(false)
                    } label: {
                        Text("Deny").foregroundStyle(label(CoveTheme.Colors.text, enabled: !draft.sending))
                            .frame(maxWidth: .infinity)
                    }.buttonStyle(.bordered)
                    if card?.understood != false {
                        let ready = card?.ready(draft.selections) == true
                        Button {
                            decide(true)
                        } label: {
                            Text(verbatim: card?.verb ?? String(localized: "Approve"))
                                .foregroundStyle(label(CoveTheme.Colors.onAccent, enabled: ready && !draft.sending))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent).tint(
                            card?.danger == true ? CoveTheme.Colors.err : CoveTheme.Colors.accent
                        )
                        .disabled(!ready)
                    }
                }
            }.controlSize(.large)
        }
    }

    /// A disabled button loses its fill, and the system dims its label in light only.
    private func label(_ color: Color, enabled: Bool) -> Color { enabled ? color : CoveTheme.Colors.text2 }

    /// In line with what stands around it.
    private func failure(_ sentence: String, _ details: String) -> some View {
        FailureLine(sentence: sentence, details: details).padding(.horizontal, -CoveTheme.Space.s1)
    }

    private func edited<Value>(_ part: WritableKeyPath<CardDraft, Value> & Sendable) -> Binding<Value> {
        Binding(get: { draft[keyPath: part] }, set: { value in inbox.edit(item) { $0[keyPath: part] = value } })
    }

    private func decide(_ allow: Bool) {
        guard let card else { return }
        Task { if await inbox.decide(item, allow: allow, card: card) { dismiss() } }
    }
}

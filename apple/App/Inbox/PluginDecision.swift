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
    @State private var opened: ScopedSessionID?
    @State private var file: TimelineAttachment?

    var body: some View {
        NavigationStack {
            PluginCardContents(
                domainID: item.id.domainID, icon: item.pluginIcon, coordinator: coordinator,
                plugin: card?.plugin ?? item.pluginName ?? item.title, account: card?.account,
                title: card?.title ?? item.text, opened: $opened, conversation: conversation, jump: { _ in onJump() }
            ) {
                if let card {
                    PluginBlocks(blocks: card.blocks, selections: edited(\.selections), openFile: { file = $0 })
                        .disabled(draft.sending)
                } else if item.kind != .pending {
                    Text(verbatim: item.text)
                } else {
                    CardUnread(failure: unread, again: reachable ? { Task { await read() } } : nil)
                }
            } footer: {
                origin
                if item.kind == .pending {
                    if let error = draft.failure {
                        CardFailure(
                            sentence: draft.sending
                                ? String(localized: "Couldn't confirm the result, check the service first")
                                : error.sentence(String(localized: "Couldn't send the answer")), details: error.details)
                    }
                    // Keeps its room while the card is read, so nothing moves when it comes.
                    answer.disabled(card == nil || draft.sending).opacity(card == nil ? 0 : 1)
                        .accessibilityHidden(card == nil)
                }
            }
            .navigationDestination(item: $file) { attachment in
                AttachmentFilePage(attachment: attachment) { ref in
                    try await coordinator.approvalAttachment(domain: item.id.domainID, ref: ref)
                }.toolbar(.visible, for: .navigationBar)
            }
        }
        .onAppear { inbox.openCard(item) }
        // Read again once the hub is back; what was read stays until then.
        .task(id: reachable) { await read() }
    }

    private func read() async {
        guard item.kind == .pending else { return }
        do throws(PluginFailure) {
            card = try await inbox.approval(for: item)
            unread = nil
        } catch {
            if !Task.isCancelled { unread = error }
        }
    }

    /// Where it was asked, on a card that is dealt with too.
    @ViewBuilder private var origin: some View {
        let device = card?.device ?? item.device
        let name = [item.session != nil ? item.title : nil, device].compactMap(\.self).joined(separator: " · ")
        if let id = item.session, let session = coordinator.appStore.domain(id: id.domainID)?.sessions[id.sessionID] {
            CardSession(title: name, agent: session.summary.agent.id, open: { opened = id }, jump: onJump)
        } else if !name.isEmpty {
            Text(verbatim: name).font(CoveTheme.Typography.footnote)
        }
    }

    private var answer: some View {
        VStack(spacing: CoveTheme.Space.s1) {
            CardInput(label: "Or tell it what to change", text: edited(\.reason))
            HStack {
                if draft.revision != nil {
                    CardButton(title: Text("Return for changes"), main: CoveTheme.Colors.accent) { decide(false) }
                } else {
                    CardButton(title: Text("Deny")) { decide(false) }
                    if card?.understood != false {
                        CardButton(
                            title: Text(verbatim: card?.verb ?? String(localized: "Approve")),
                            main: card?.danger == true ? CoveTheme.Colors.err : CoveTheme.Colors.accent,
                            ready: card?.ready(draft.selections) == true
                        ) { decide(true) }
                    }
                }
            }.controlSize(.large)
        }
    }

    private func edited<Value>(_ part: WritableKeyPath<CardDraft, Value> & Sendable) -> Binding<Value> {
        Binding(get: { draft[keyPath: part] }, set: { value in inbox.edit(item) { $0[keyPath: part] = value } })
    }

    private func decide(_ allow: Bool) {
        guard let card else { return }
        Task { if await inbox.decide(item, allow: allow, card: card) { dismiss() } }
    }
}

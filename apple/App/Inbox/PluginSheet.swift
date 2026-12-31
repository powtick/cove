import CoveKit
import SwiftUI

extension EnvironmentValues {
    @Entry var approvalSessionJump: (() -> Void)? = nil
}

struct PluginCardSheet<BodyContent: View, Footer: View>: View {
    let item: InboxItem
    let coordinator: AppCoordinator
    let plugin: String?
    let account: String?
    let title: String
    let conversation: (ScopedSessionID) -> AnyView
    let jump: () -> Void
    @ViewBuilder let content: () -> BodyContent
    @ViewBuilder let footer: () -> Footer
    var body: some View {
        NavigationStack {
            PluginCardContents(
                domainID: item.id.domainID, icon: item.pluginIcon, coordinator: coordinator,
                plugin: plugin ?? item.pluginName ?? item.title, account: account, title: title, content: content,
                footer: footer
            )
            .navigationDestination(for: ScopedSessionID.self) { id in
                conversation(id).toolbar(.visible, for: .navigationBar).environment(\.approvalSessionJump, jump)
            }
        }
    }
}

struct PluginOrigin: View {
    let item: InboxItem
    let coordinator: AppCoordinator
    let device: String?
    let onJump: () -> Void
    var body: some View {
        let name = [item.session != nil ? item.title : nil, device ?? item.device].compactMap { $0 }.joined(
            separator: " · ")
        if let id = item.session, let session = coordinator.appStore.domain(id: id.domainID)?.sessions[id.sessionID] {
            HStack(spacing: CoveTheme.Space.s1) {
                NavigationLink(value: id) {
                    AgentMarkView(agentID: session.summary.agent.id, state: .unread)
                    Text(verbatim: name).lineLimit(2)
                }.accessibilityLabel(Text("View session here")).frame(minHeight: CoveTheme.Size.hit)
                Button(action: onJump) {
                    Image(systemName: "bubble.left.and.bubble.right").frame(
                        minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }.accessibilityLabel("COVE_INBOX_JUMP")
                Spacer(minLength: 0)
            }.font(CoveTheme.Typography.subheadline).foregroundStyle(CoveTheme.Colors.text2)
        } else if !name.isEmpty {
            Text(verbatim: name).font(CoveTheme.Typography.footnote)
        }
    }
}

struct CardInput: View {
    let label: LocalizedStringKey
    @Binding var text: String
    @Environment(\.isEnabled) private var enabled
    var body: some View {
        HStack {
            Image(systemName: "pencil").foregroundStyle(CoveTheme.Colors.text2)
            TextField(label, text: $text, axis: .vertical).accessibilityIdentifier("plugin-revision").lineLimit(1...3)
        }.padding(.horizontal, CoveTheme.Space.s2).frame(minHeight: CoveTheme.Size.hit)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            .opacity(enabled ? 1 : CoveTheme.Opacity.disabled)
    }
}

struct PluginCardContents<BodyContent: View, Footer: View>: View {
    let domainID: String
    let icon: String?
    let coordinator: AppCoordinator
    let plugin: String
    let account: String?
    let title: String
    @ViewBuilder let content: () -> BodyContent
    @ViewBuilder let footer: () -> Footer
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                Text(verbatim: title).font(CoveTheme.Typography.headline)
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(CoveTheme.Space.s2)
        }
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack(spacing: CoveTheme.Space.s1) {
                if let domain = coordinator.appStore.domain(id: domainID) {
                    PluginIconView(
                        coordinator: coordinator, domain: domain, icon: icon,
                        size: CoveTheme.Size.pluginCard)
                }
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    Text(verbatim: plugin).font(CoveTheme.Typography.headline)
                    if let account {
                        Text(verbatim: account).font(CoveTheme.Typography.footnote).foregroundStyle(
                            CoveTheme.Colors.text2)
                    }
                }
                Spacer(minLength: 0)
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark").coveIconFrame(CoveTheme.Size.hit)
                }.buttonStyle(.coveCircle).glassEffect(.regular, in: Circle()).accessibilityLabel("Close")
            }.padding(.horizontal, CoveTheme.Space.s2).padding(.vertical, CoveTheme.Space.s1).background(.bar)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                Divider()
                footer()
            }.padding(.horizontal, CoveTheme.Space.s2).padding(.bottom, CoveTheme.Space.s1).background(.bar)
        }
    }
}

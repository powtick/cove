import CoveKit
import SwiftUI

// The parts of a plugin's card (design/inbox.md §3, §6): a request and an event are read, told and answered alike.

extension EnvironmentValues {
    @Entry var approvalSessionJump: (() -> Void)? = nil
}

/// The session a card is about: its name opens it there, the button after it leads to its page and leaves the card.
struct CardSession: View {
    let title: String
    let agent: String?
    let open: () -> Void
    let jump: () -> Void

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Button(action: open) {
                HStack(spacing: CoveTheme.Space.s1) {
                    if let agent { AgentMarkView(agentID: agent) }
                    Text(verbatim: title.isEmpty ? String(localized: "Untitled") : title).lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                .frame(minHeight: CoveTheme.Size.hit)
            }
            .buttonStyle(.cove)
            .accessibilityLabel(Text("View session here"))
            .accessibilityValue(Text(verbatim: title))
            Button(action: jump) {
                Image(systemName: "bubble.left.and.bubble.right").frame(
                    minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
            }
            .buttonStyle(.cove)
            .accessibilityLabel("COVE_INBOX_JUMP")
            Spacer(minLength: 0)
        }
        .font(CoveTheme.Typography.subheadline).foregroundStyle(CoveTheme.Colors.text2)
    }
}

/// What stands for what is not read yet: its bars after a moment, or why it was not. `again`: while its hub can be asked.
struct CardUnread: View {
    let failure: PluginFailure?
    let again: (() -> Void)?

    var body: some View {
        if let failure {
            CardFailure(
                sentence: failure.sentence(String(localized: "Couldn't load the details")), details: failure.details,
                again: again)
        } else {
            LoadingBarsView()
        }
    }
}

/// In line with what stands around it.
struct CardFailure: View {
    let sentence: String
    let details: String
    var again: (() -> Void)?

    var body: some View {
        FailureLine(sentence: sentence, details: details, again: again).padding(.horizontal, -CoveTheme.Space.s1)
    }
}

/// The box of a card.
struct CardInput: View {
    let label: LocalizedStringKey
    @Binding var text: String
    var focus: FocusState<Bool>.Binding?
    @FocusState private var own: Bool
    @Environment(\.isEnabled) private var enabled
    var body: some View {
        let focus = focus ?? $own
        HStack {
            Image(systemName: "pencil").foregroundStyle(CoveTheme.Colors.text2)
            TextField(label, text: $text, axis: .vertical).accessibilityIdentifier("plugin-revision")
                .lineLimit(1...3)
                .focused(focus)
        }.padding(.horizontal, CoveTheme.Space.s2).frame(minHeight: CoveTheme.Size.hit)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            // All of the box writes: where it took no press, the button over it did.
            .contentShape(Rectangle())
            .onTapGesture { focus.wrappedValue = true }
            .opacity(enabled ? 1 : CoveTheme.Opacity.disabled)
    }
}

/// A button under the box, all of them as wide as each other. `main`: what the card is for, in its tint.
struct CardButton: View {
    let title: Text
    var main: Color?
    var ready = true
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        let button = Button(action: action) {
            // A disabled button loses its fill, and the system dims its label in light only.
            title.foregroundStyle(
                enabled && ready
                    ? main == nil ? CoveTheme.Colors.text : CoveTheme.Colors.onAccent : CoveTheme.Colors.text2
            )
            .frame(maxWidth: .infinity)
        }
        .disabled(!ready)
        if let main {
            button.buttonStyle(.borderedProminent).tint(main)
        } else {
            button.buttonStyle(.bordered)
        }
    }
}

/// A card's page: whose it is over it, what it says, and its action area at the bottom. The session opened from it lies
/// over it, so going back finds it as it was.
struct PluginCardContents<BodyContent: View, Footer: View>: View {
    let domainID: String
    let icon: String?
    let coordinator: AppCoordinator
    let plugin: String
    let account: String?
    let title: String
    @Binding var opened: ScopedSessionID?
    let conversation: (ScopedSessionID) -> AnyView
    let jump: (ScopedSessionID) -> Void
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
        .scrollDismissesKeyboard(.interactively)
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(item: $opened) { id in
            conversation(id).toolbar(.visible, for: .navigationBar).environment(\.approvalSessionJump) { jump(id) }
        }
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

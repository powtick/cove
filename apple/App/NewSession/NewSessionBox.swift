import CoveKit
import SwiftUI

/// One target above the composer. The branch truncates first, then the project, then the device.
struct NewSessionTargetBar: View {
    let model: NewSessionModel
    let locked: Bool
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.tight) {
                Image(systemName: "desktopcomputer")
                    .foregroundStyle(CoveTheme.Colors.text2)
                if let label = model.label {
                    HStack(spacing: 0) {
                        Text(label.device)
                            .foregroundStyle(CoveTheme.Colors.text2)
                            .layoutPriority(2)
                        Text(verbatim: " · \(label.project ?? String(localized: "Folder"))")
                            .foregroundStyle(rest)
                            .layoutPriority(1)
                        if let last = label.last {
                            Text(verbatim: " · \(lastText(last))")
                                .foregroundStyle(rest)
                                .truncationMode(.middle)
                        }
                    }
                }
                Image(systemName: "chevron.up.chevron.down")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .font(CoveTheme.Typography.subheadline)
            .lineLimit(1)
            .padding(.horizontal, CoveTheme.Space.s1)
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.covePill)
        .accessibilityLabel("Choose Environment")
        .accessibilityIdentifier("new-target")
        .accessibilityValue(accessibleValue)
    }

    private var rest: Color {
        locked ? CoveTheme.Colors.text3 : CoveTheme.Colors.text2
    }

    private func lastText(_ last: NewSessionTargetLabel.Last) -> String {
        switch last {
        case .branch(let branch): branch
        case .fresh(let name): String(localized: "New worktree \(name)")
        }
    }

    private var accessibleValue: String {
        guard let label = model.label else { return "" }
        let parts =
            [label.device, label.project ?? String(localized: "Folder")] + [label.last.map(lastText)].compactMap(\.self)
        return parts.joined(separator: " · ")
    }
}

/// Keep the agent, model, effort and send button together when the controls wrap.
struct NewSessionBox: View {
    @Bindable var model: NewSessionModel
    var promptFocused: FocusState<Bool>.Binding
    @Binding var picker: AttachmentPicker?
    let onSend: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            AttachmentChipStripView(items: model.modelAttachments, composer: model)
                .padding(.horizontal, CoveTheme.Space.s1Half)

            // design-lint: allow H13 states.md §4: one of the few placeholders allowed, it says what to write.
            TextField(String(localized: "Describe the task"), text: $model.draftText, axis: .vertical)
                .font(CoveTheme.Typography.body)
                .foregroundStyle(CoveTheme.Colors.text)
                .lineLimit(1...ComposerLines.max)
                .padding(.horizontal, CoveTheme.Space.s2)
                .focused(promptFocused)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { promptFocused.wrappedValue = true }
                .accessibilityIdentifier("new-prompt")

            ComposerConfigPills(
                config: model.config, menu: model.modelMenu, selection: model.selectedModel,
                launch: true, waitsForTurn: false,
                onSelect: { model.pick(option: $0, value: $1) }, onSelectModel: model.modelMenu.select
            ) {
                ComposerAttachMenu(picker: $picker)
                    .accessibilityIdentifier("new-attach")
            } trailing: {
                sendButton
            }
            .padding(.horizontal, CoveTheme.Space.s1)
            .padding(.bottom, CoveTheme.Space.tight)
        }
        .coveDock(cornerRadius: CoveTheme.Radius.composer, focused: promptFocused.wrappedValue)
    }

    private var sendButton: some View {
        ComposerRoundButton(systemImage: "arrow.up", enabled: model.canSend, action: onSend)
            .accessibilityLabel("Send")
            .accessibilityIdentifier("new-send")
            .keyboardShortcut(.return, modifiers: .command)
    }
}

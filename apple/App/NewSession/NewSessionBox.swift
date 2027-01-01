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
                        if !model.usesTopicHome {
                            Text(verbatim: " · \(label.project ?? String(localized: "Folder"))")
                                .foregroundStyle(rest)
                                .layoutPriority(1)
                        }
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
        if model.usesTopicHome { return label.device }
        let parts =
            [label.device, label.project ?? String(localized: "Folder")] + [label.last.map(lastText)].compactMap(\.self)
        return parts.joined(separator: " · ")
    }
}

/// Keep the agent, model, effort and send button together when the controls wrap.
struct NewSessionBox: View {
    /// An automation's box also writes to a session that is there, and a terminal's command (modules.md §2).
    enum Writes {
        case launch, message, command
    }

    @Bindable var model: NewSessionModel
    var promptFocused: FocusState<Bool>.Binding
    @Binding var picker: AttachmentPicker?
    var writes = Writes.launch
    var event: AutomationEventTitle? = nil
    /// Nil in an automation, whose box is saved with it: there the agent is chosen in the box.
    var onSend: (() -> Void)?

    var body: some View {
        if onSend == nil {
            // One of the form's own blocks.
            content.padding(.top, CoveTheme.Space.s1)
        } else {
            content.coveDock(cornerRadius: CoveTheme.Radius.composer, focused: promptFocused.wrappedValue)
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            if model.isCreating, let agent = model.agent {
                Text("Reply to \(agent.name)")
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .padding(.top, CoveTheme.Space.s1Half)
            } else {
                message
            }
            controls
                .padding(.bottom, CoveTheme.Space.tight)
        }
    }

    @ViewBuilder private var message: some View {
        if let event {
            event
                .font(CoveTheme.Typography.subheadline)
                .padding(.horizontal, CoveTheme.Space.s1Half)
        }
        AttachmentChipStripView(items: model.modelAttachments, composer: model)
            .padding(.horizontal, CoveTheme.Space.s1Half)

        // design-lint: allow H13 states.md §4: one of the few placeholders allowed, it says what to write.
        TextField(
            writes == .command ? String(localized: "Run a command") : String(localized: "Describe the task"),
            text: $model.draftText, axis: .vertical
        )
        .font(writes == .command ? CoveTheme.Typography.code : CoveTheme.Typography.body)
        .foregroundStyle(CoveTheme.Colors.text)
        .lineLimit(1...ComposerLines.max)
        .padding(.horizontal, CoveTheme.Space.s2)
        .focused(promptFocused)
        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { promptFocused.wrappedValue = true }
        .accessibilityIdentifier("new-prompt")
    }

    @ViewBuilder private var controls: some View {
        switch writes {
        case .launch:
            ComposerConfigPills(
                config: model.config, menu: model.modelMenu, selection: model.selectedModel,
                launch: true, waitsForTurn: false,
                onSelect: { model.pick(option: $0, value: $1) }, onSelectModel: model.modelMenu.select
            ) {
                attach
                if onSend == nil { NewSessionAgentPill(model: model) }
            } trailing: {
                if let onSend { sendButton(onSend) }
            }
            .padding(.horizontal, CoveTheme.Space.s1)
        case .message:
            attach
                .padding(.horizontal, CoveTheme.Space.s1)
        case .command:
            EmptyView()
        }
    }

    private var attach: some View {
        ComposerAttachMenu(picker: $picker)
            .accessibilityIdentifier("new-attach")
    }

    private func sendButton(_ onSend: @escaping () -> Void) -> some View {
        ComposerRoundButton(systemImage: "arrow.up", enabled: model.canSend, action: onSend)
            .accessibilityLabel("Send")
            .accessibilityIdentifier("new-send")
            .keyboardShortcut(.return, modifiers: .command)
    }
}

/// The agent, where the page's title doesn't name it.
private struct NewSessionAgentPill: View {
    let model: NewSessionModel

    var body: some View {
        if let agent = model.agent {
            Menu {
                NewSessionAgentPicker(model: model)
            } label: {
                AgentMarkView(agentID: agent.id)
                    .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
            }
            .buttonStyle(.coveMenuCircle)
            .accessibilityLabel("Agent")
            .accessibilityValue(Text(verbatim: agent.name))
        }
    }
}

/// The device's agents with their marks, the one new sessions start with checked.
struct NewSessionAgentPicker: View {
    let model: NewSessionModel
    var chatOnly = false

    var body: some View {
        let selection = Binding<String?>(
            get: { model.agent.flatMap { $0.installed ? $0.id : nil } },
            set: { if let id = $0 { model.chooseAgent(id) } })
        Picker("Agent", selection: selection) {
            ForEach(model.agents.filter { !chatOnly || $0.id != AutomationText.terminalAgent }) { agent in
                Label {
                    Text(agent.name)
                } icon: {
                    AgentMarkImage(agentID: agent.id)
                }
                .tag(agent.id)
            }
        }
        .pickerStyle(.inline)
        .accessibilityIdentifier("new-agent")
    }
}

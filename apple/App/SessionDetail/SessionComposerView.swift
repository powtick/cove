import CoveKit
import SwiftUI

/// The composer (components §7): one `dock` box at `composer` radius; the text on top, then ＋ and the
/// permission mode on the left, the model pill and send on the right (Codex's layout).
struct SessionComposerView: View {
    @Bindable var model: SessionDetailModel
    @Binding var picker: AttachmentPicker?

    @Binding var composerFocused: Bool
    enum Mode { case entry, compact, full }
    let mode: Mode
    @State private var openingDraft = false
    @State private var selectedIndex = 0
    @State private var completionRowHeight = CoveTheme.Size.hit
    @State private var completionsHidden = false
    @State private var composing = false
    @State private var selection: NSRange?
    private typealias FileResults = (mention: WorkspaceMention, matches: [WorkspaceFileMatch])
    @State private var results: FileResults?

    private var mention: WorkspaceMention? {
        guard composerFocused, model.filesOnline, !composing, !completionsHidden, let selection else { return nil }
        return WorkspaceMention(
            draft: model.draftText, selection: selection, root: model.fileRoot, platform: model.devicePlatform)
    }

    private var suggestions: FileResults? {
        guard let results, results.mention == mention, !results.matches.isEmpty else { return nil }
        return results
    }

    // Slash commands currently require a single word. If they ever overlap with a mention,
    // the visible command list takes priority for both display and keyboard selection.
    private var commands: [SessionSlashCommand] {
        composing || completionsHidden ? [] : model.matchingCommands
    }

    private var completionCount: Int {
        guard model.commandNotice == nil else { return 0 }
        let count = commands.count
        return count > 0 ? count : suggestions?.matches.count ?? 0
    }

    private var submitSlash: Bool {
        !composing && canSend && model.draftText.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")
    }

    private var waitsForTurn: Bool { model.header.isWorking || model.pendingCard != nil }

    var body: some View {
        if mode == .entry && !openingDraft {
            Button {
                openingDraft = true
            } label: {
                Text(placeholder)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .lineLimit(1)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.coveInset(CoveTheme.Radius.composer))
            .coveDock(cornerRadius: CoveTheme.Radius.composer)
        } else {
            draft
        }
    }

    private var draft: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            completionsStrip
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ComposerTopRows(model: model)
                if let change = model.switchingTo {
                    Text(String(localized: "Switching to \(model.composerConfig.modelLabel(for: change))"))
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .padding(.horizontal, CoveTheme.Space.s2)
                }

                AttachmentChipStripView(items: model.modelAttachments, composer: model)
                    .padding(.horizontal, CoveTheme.Space.s1Half)

                SessionDraftField(
                    text: $model.draftText, selection: $selection, composing: $composing, focused: $composerFocused,
                    placeholder: placeholder, maxLines: mode == .full ? ComposerLines.max : 1,
                    completionCount: completionCount, submitSlash: submitSlash, onKey: completionKey
                )
                .overlay(alignment: .topLeading) {
                    if model.draftText.isEmpty {
                        Text(placeholder).font(CoveTheme.Typography.body)
                            .foregroundStyle(CoveTheme.Colors.text3)
                            .lineLimit(1)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.top, CoveTheme.Space.s1Half)
                .task {
                    if openingDraft { composerFocused = true }
                }
                .onChange(of: mode) { _, mode in
                    if mode != .entry { openingDraft = false }
                }
                .onChange(of: model.draftText) { _, text in
                    if text.isEmpty { selection = nil }
                    selectedIndex = 0
                    completionsHidden = false
                }
                .task(id: mention) { [request = mention] in
                    guard !Task.isCancelled else { return }
                    results = nil
                    guard let request else { return }
                    let items = await model.searchWorkspaceFiles(for: request)
                    guard !Task.isCancelled, request == self.mention else { return }
                    selectedIndex = 0
                    results = (request, items)
                }

                ComposerConfigPills(
                    config: model.composerConfig,
                    menu: model.modelMenu, selection: model.selectedModel, launch: false,
                    waitsForTurn: waitsForTurn,
                    onSelect: { id, value in Task { await model.setConfigOption(id: id, value: value) } },
                    onSelectModel: { choice in Task { await model.setModel(choice) } }
                ) {
                    if model.header.capabilities.attachmentCapability != nil { ComposerAttachMenu(picker: $picker) }
                } trailing: {
                    trailingControls
                }
                .popover(item: $model.commandMenu) { menu in
                    commandPicker(menu)
                        .presentationDetents([.medium, .large])
                }
                .padding(.horizontal, CoveTheme.Space.tight)
                .padding(.bottom, CoveTheme.Space.tight)
            }
            .coveDock(cornerRadius: CoveTheme.Radius.composer, focused: composerFocused)
        }
        .disabled(model.switchingTo != nil)
    }

    /// Idle: send. Running with nothing written: interrupt. Running with a draft: “Queue” and interrupt.
    @ViewBuilder
    private var trailingControls: some View {
        let working = model.header.isWorking
        if working && hasDraftContent {
            Button(action: send) {
                Text("Queue")
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .padding(.horizontal, CoveTheme.Space.s1Half)
                    .frame(minHeight: CoveTheme.Size.send)
                    .background(CoveTheme.Colors.fill2, in: Capsule())
            }
            .buttonStyle(.covePill)
            .disabled(!canSend)
        }
        if working && model.header.capabilities.canInterrupt && !model.header.isCached {
            ComposerRoundButton(systemImage: "stop.fill", enabled: !model.isInterrupting) {
                Task { await model.interrupt() }
            }
            .accessibilityLabel(model.isInterrupting ? "Interrupting" : "Interrupt")
        } else if !working {
            ComposerRoundButton(systemImage: "arrow.up", enabled: canSend, action: send)
                .accessibilityLabel("Send")
        }
    }

    /// states.md §4: the only placeholder here names the agent (“Reply to Claude Code”).
    private var placeholder: String {
        String(localized: "Reply to \(model.header.agentName)")
    }

    private func send() {
        composerFocused = false
        dismissSessionKeyboard()
        Task { await model.sendCurrentDraft() }
    }

    @ViewBuilder
    private var completionsStrip: some View {
        if let notice = model.commandNotice {
            Text(verbatim: notice.sentence)
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
                .textSelection(.enabled)
                .padding(.horizontal, CoveTheme.Space.s2)
        } else if !commands.isEmpty {
            completionList(commands, choose: choose) { command in
                Text(verbatim: "/\(command.name)")
                    .font(CoveTheme.Typography.codeBold).foregroundStyle(CoveTheme.Colors.text)
                    .layoutPriority(1)
                if let description = command.description {
                    Text(verbatim: description)
                        .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
                }
            }
        } else if let suggestions {
            let pick: (WorkspaceFileMatch) -> Void = { insert($0, from: suggestions.mention) }
            completionList(suggestions.matches, choose: pick) { match in
                Image(systemName: match.isDirectory ? "folder" : "doc")
                    .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
                Text(verbatim: match.path)
                    .font(CoveTheme.Typography.code).foregroundStyle(CoveTheme.Colors.text)
                    .truncationMode(.middle)
            }
        }
    }

    private var hasDraftContent: Bool {
        !model.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || model.attachments.contains(where: \.isReadyToSend)
    }

    private var canSend: Bool {
        !model.attachments.contains(where: \.isUploading) && hasDraftContent && model.canSubmitModel
    }

    private func completionList<Item: Identifiable, Label: View>(
        _ items: [Item], choose: @escaping (Item) -> Void, @ViewBuilder label: @escaping (Item) -> Label
    ) -> some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        Button {
                            choose(item)
                        } label: {
                            HStack(spacing: CoveTheme.Space.s1) { label(item) }
                                .lineLimit(1)
                                .padding(.horizontal, CoveTheme.Space.s2)
                                .padding(.vertical, CoveTheme.Space.s1)
                                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                                .onGeometryChange(for: CGFloat.self) {
                                    $0.size.height
                                } action: { height in
                                    completionRowHeight = height
                                }
                        }
                        .buttonStyle(.coveInset(CoveTheme.Radius.menuTouch, selected: index == selectedIndex))
                        .accessibilityAddTraits(index == selectedIndex ? .isSelected : [])
                        .id(index)
                    }
                }
            }
            .frame(height: CGFloat(min(items.count, 4)) * completionRowHeight)
            .onChange(of: selectedIndex) { _, index in scroll.scrollTo(index) }
        }
        .clipShape(RoundedRectangle(cornerRadius: CoveTheme.Radius.menuTouch))
        .coveDock(cornerRadius: CoveTheme.Radius.menuTouch)
    }

    private func completionKey(_ key: KeyEquivalent) {
        guard composerFocused, !composing else { return }
        let count = completionCount
        guard count > 0 else {
            if key == .return && submitSlash { send() }
            return
        }
        switch key {
        case .escape:
            completionsHidden = true
        case .return, .tab:
            let index = min(selectedIndex, count - 1)
            if !commands.isEmpty {
                choose(commands[index])
            } else if let suggestions {
                insert(suggestions.matches[index], from: suggestions.mention)
            }
        default:
            selectedIndex = (selectedIndex + (key == .upArrow ? -1 : 1) + count) % count
        }
    }

    private func insert(_ match: WorkspaceFileMatch, from lookup: WorkspaceMention) {
        guard let edit = lookup.inserting(match, ifCurrent: mention) else { return }
        selection = edit.caret
        model.draftText = edit.draft
        composerFocused = true
    }

    private func choose(_ command: SessionSlashCommand) {
        selection = nil
        model.selectCommand(command)
        if model.commandMenu != nil { composerFocused = false }
    }

    /// The same choices as the pills, presented by the system when a slash command opens them.
    private func commandPicker(_ menu: SessionCommandMenu) -> some View {
        NavigationStack {
            List {
                switch menu {
                case .mode:
                    if let option = model.composerConfig.mode {
                        ConfigOptionItems(option: option, waitsForTurn: waitsForTurn) { id, value in
                            model.commandMenu = nil
                            Task { await model.setConfigOption(id: id, value: value) }
                        }
                        .disabled(!option.settable)
                    }
                case .model:
                    ModelMenuContent(
                        menu: model.modelMenu, config: model.composerConfig, selection: model.selectedModel,
                        launch: false, waitsForTurn: waitsForTurn
                    ) { choice in
                        model.commandMenu = nil
                        Task { await model.setModel(choice) }
                    }
                }
            }
            .coveSheetList()
            .navigationTitle(menu == .mode ? String(localized: "Permission Mode") : String(localized: "Model"))
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

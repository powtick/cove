import CoveKit
import SwiftUI

/// The session's one bottom area (`design/components.md` §7–§9): the closed-session line, the rewind or fork
/// confirmation, or the live region (card, goal, queue, composer). It floats over the conversation; when a card
/// shows, the window color with a 24pt fade at its top sits behind card and composer so no text shows between.
struct SessionBottomArea: View {
    @Bindable var model: SessionDetailModel
    @Environment(BackgroundModel.self) private var background
    let onRetryConnection: () -> Void
    var onUpdateApp: (() -> Void)? = nil
    let onReadPlan: () -> Void
    let onOpenSession: (String) -> Void
    /// A topic's closed main session can be replaced as well as resumed.
    var onReplaceMain: (() -> Void)? = nil
    let onForked: (ScopedSessionID) -> Void

    @State private var selectedResumeLocation: ResumeLocationChoice = .main
    @State private var composerFocused = false
    @Environment(\.sessionPageHeights) private var heights
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var editingCard = false
    @State private var expanded = false
    @State private var composerHeight = CoveTheme.Size.composerLine
    @State private var picker: AttachmentPicker?
    /// Counts local “Allow once”“Deny” answers that went through, for the success haptic (motion rule 8).
    @State private var decisiveAnswers = 0

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if let notice = model.unknownRequest {
                UnknownRequestBannerView(
                    notice: notice,
                    onCheckStatus: { Task { await model.checkUnknownRequest() } },
                    onDismiss: { model.dismissUnknownRequest() }
                )
            }
            if model.header.isArchived {
                archivedRestoreBar
            } else if let preview = model.activePreview {
                historyPreviewBar(preview)
            } else {
                liveBottomRegion
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.top, CoveTheme.Space.s1)
        .padding(.bottom, CoveTheme.Space.s1)
        .background(alignment: .top) {
            if showsCard {
                CoveBottomFade()
            }
        }
        // motion: Bottom area growing and shrinking
        .animation(
            reduceMotion ? nil : .smooth(duration: showsCard ? CoveTheme.Motion.base : CoveTheme.Motion.fast),
            value: showsCard
        )
        // motion: Bottom area growing and shrinking
        .animation(
            reduceMotion ? nil : .smooth(duration: strip ? CoveTheme.Motion.quick : CoveTheme.Motion.fast), value: strip
        )
        .onChange(of: visibleCard?.occurrence) { _, _ in
            expanded = false
            editingCard = false
        }
        .onChange(of: typing || editingCard) { _, editing in if editing { expanded = false } }
        .sensoryFeedback(.success, trigger: decisiveAnswers)
        .modifier(AttachmentPickers(picker: $picker, onPhoto: model.addPhoto(data:), onFile: model.addFile(at:)))
    }

    private func closedText(now: Date) -> AttributedString {
        switch model.resumeBlock {
        case .deviceRemoved: return AttributedString(localized: "Closed · Device removed. Can't restore this session")
        case .unsupported:
            return AttributedString(localized: "Closed · \(model.header.agentName) can't resume this session")
        case .deviceOffline: return AttributedString(localized: "Closed · Device offline. Restore when it reconnects")
        case nil: break
        }
        if model.resumePreview?.serviceRemoved == true {
            if let removed = model.selectedModel {
                return AttributedString(localized: "\(removed.model) was removed")
            }
            return AttributedString(localized: "The previous model was removed")
        }
        guard let at = model.header.archivedAt else { return AttributedString(localized: "Closed") }
        let when: String =
            switch TimeFormatter.relativeTimeToken(iso: at, now: now) {
            case .justNow: String(localized: "just now")
            case .minutes(let n): String(localized: "\(n) min ago")
            case .sameDayClock(let time): time
            case .yesterday: String(localized: "yesterday")
            case .weekday(let date): date.formatted(.dateTime.weekday())
            case .monthDay(let date): date.formatted(.dateTime.month(.abbreviated).day())
            }
        if let peer = model.header.closedBy {
            return AttributedString(localized: "Closed by \(peer.linkedTitle) \(when)")
        }
        return AttributedString(localized: "Closed \(when)")
    }

    /// The bottom area of a closed session (`design/components.md` §7) shows the archive mark, status and
    /// restore action above a description of the effect on the worktree or branch.
    private var archivedRestoreBar: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "archivebox")
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text3)
                TimelineView(.everyMinute) { context in
                    PeerLine(
                        text: closedText(now: context.date), sessionID: model.header.closedBy?.id,
                        onOpenSession: onOpenSession)
                }
                .fixedSize(horizontal: false, vertical: true)
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
                Spacer(minLength: CoveTheme.Space.s1)
                if model.offersRestore {
                    let canResume = model.canRestore
                    Button {
                        let choice: ResumeLocationChoice? =
                            model.resumePreview?.needs == .location ? selectedResumeLocation : nil
                        Task { _ = await model.resumeSession(location: choice) }
                    } label: {
                        Text("Restore Session")
                            .fixedSize()
                            .font(CoveTheme.Typography.subheadlineMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .padding(.horizontal, CoveTheme.Space.s1Half)
                            .frame(minHeight: CoveTheme.Size.send)
                            .background(CoveTheme.Colors.fill2, in: Capsule())
                            .opacity(canResume ? 1 : CoveTheme.Opacity.disabled)
                    }
                    .buttonStyle(.covePill)
                    .disabled(!canResume)
                }
            }
            .frame(minHeight: CoveTheme.Size.send)

            if let onReplaceMain {
                Button("Replace Main Session", action: onReplaceMain)
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .buttonStyle(.covePill)
            }

            if model.offersRestore, let preview = model.resumePreview {
                if preview.serviceRemoved {
                    HStack {
                        Text("Restore to")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                        Menu {
                            ModelMenuItems(
                                menu: model.modelMenu, config: model.resumeMenuConfig,
                                selection: model.modelMenu.selection,
                                allowSubscription: true,
                                onSelect: model.modelMenu.select)
                        } label: {
                            HStack(spacing: CoveTheme.Space.tight) {
                                let prompt = String(localized: "Choose a model")
                                Text(
                                    verbatim: model.modelMenu.selection.map(model.resumeMenuConfig.modelLabel) ?? prompt
                                )
                                .lineLimit(1)
                                .truncationMode(.middle)
                                Image(systemName: "chevron.up.chevron.down")
                            }
                        }
                        .disabled(
                            !model.header.domainReachable
                                || model.modelMenu.pickerState(fallback: model.resumeMenuConfig) != .ready
                                || model.isResuming
                        )
                        .frame(minHeight: CoveTheme.Size.hit)
                    }
                }
                if preview.needs == .checkout, let branch = preview.branch {
                    Text(String(localized: "The worktree was deleted; restoring checks out \(branch) again"))
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                } else if preview.needs == .location {
                    if let branch = preview.branch {
                        Text(String(localized: "The branch \(branch) no longer exists"))
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    HStack(spacing: CoveTheme.Space.s1) {
                        Text("Restore to")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                        Picker("Restore to", selection: $selectedResumeLocation) {
                            Text("main").tag(ResumeLocationChoice.main)
                            Text(String(localized: "New branch \(preview.branch ?? "")"))
                                .tag(ResumeLocationChoice.newBranch)
                        }
                        .pickerStyle(.segmented)
                    }
                }
            }
        }
        .padding(.leading, CoveTheme.Space.s2)
        .padding([.trailing, .vertical], CoveTheme.Space.s1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .coveDock(cornerRadius: CoveTheme.Radius.composer)
    }

    /// components §6: the rewind or fork waiting in place, in the bottom area's one block: what it does, the
    /// files switch (a rewind of an agent that can put files back), then cancel and the action as two halves.
    private func historyPreviewBar(_ preview: HistoryActionPreview) -> some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            switch preview {
            case .rewind(_, _, let affected, let canRestoreFiles, _):
                let count = affected.count
                Text(
                    canRestoreFiles
                        ? (count == 1
                            ? String(localized: "Undo the turn after this")
                            : String(localized: "Undo the \(count) turns after this"))
                        : (count == 1
                            ? String(localized: "Undo the turn after this; keep files")
                            : String(localized: "Undo the \(count) turns after this; keep files"))
                )
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)

                if canRestoreFiles {
                    Toggle("Undo file changes too", isOn: $model.rewindRestoresFiles)
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .frame(minHeight: CoveTheme.Size.hit)
                }

                previewButtons(action: "Rewind", tint: CoveTheme.Colors.err) {
                    Task { await model.confirmRewind() }
                }

            case .fork:
                Text("Start a new session from this turn; this session stays unchanged")
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text2)

                previewButtons(action: "Fork", tint: CoveTheme.Colors.accent) {
                    Task {
                        if let newSessionID = await model.confirmFork() {
                            onForked(ScopedSessionID(domainID: model.domainID, sessionID: newSessionID))
                        }
                    }
                }
            }
        }
        .padding(CoveTheme.Space.s2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .coveDock(cornerRadius: CoveTheme.Radius.composer)
    }

    /// Cancel and the action each occupy half the row.
    private func previewButtons(
        action: LocalizedStringKey,
        tint: Color,
        perform: @escaping () -> Void
    ) -> some View {
        HStack(spacing: CoveTheme.Space.buttonGap) {
            Button {
                model.activePreview = nil
            } label: {
                Text("Cancel")
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            }
            .buttonStyle(.coveCard)

            Button(action: perform) {
                Text(action)
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.onAccent)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(tint, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            }
            .buttonStyle(.coveCard)
        }
        .padding(.top, CoveTheme.Space.s1)
    }

    private var visibleCard: PendingInteractionCard? {
        guard model.visibleComposerBlock == nil, model.activePreview == nil, !model.header.isArchived,
            let card = background.card(for: nil)
        else { return nil }
        return card
    }

    private var strip: Bool {
        model.visibleComposerBlock != nil || model.header.startupBlocked
            || model.header.capabilities.promptRestriction != nil
    }
    private var composerMode: SessionComposerView.Mode {
        guard showsCard, heights?.keyboard == true else { return .full }
        return cardLayout?.showsEntry == true ? .entry : .compact
    }

    private var typing: Bool { heights?.keyboard == true && composerFocused }
    private var cardLayout: SessionCardLayout? {
        heights?.layout(
            form: visibleCard?.kind == .form, composer: composerHeight,
            composing: composerFocused, editing: editingCard, expanded: expanded)
    }

    private func toggleSummary() {
        // motion: Bottom area growing and shrinking
        withAnimation(reduceMotion ? nil : .smooth(duration: expanded ? CoveTheme.Motion.quick : CoveTheme.Motion.fast))
        {
            expanded.toggle()
            if !expanded { composerFocused = true }
        }
    }

    private var showsCard: Bool { visibleCard != nil }

    private func interaction(_ card: PendingInteractionCard) -> some View {
        let toggle: (() -> Void)? = typing || expanded ? { self.toggleSummary() } : nil
        return InteractionCardView(
            card: card,
            isInReader: false,
            composerFocused: composerFocused,
            layout: cardLayout, agent: model.header.agentName,
            toggleSummary: toggle, editingChanged: { editingCard = $0 },
            isSubmitting: model.isResponding || card.isResolving,
            failure: model.answerFailure,
            onAnswer: { answer in
                Task {
                    await model.respond(to: card, with: answer)
                    guard case .choice(let optionID, _, _) = answer else { return }
                    let kind = card.options.first { $0.id == optionID }?.kind
                    if model.failure == nil, kind == .allowOnce || kind == .deny {
                        decisiveAnswers += 1
                    }
                }
            },
            onReadPlan: onReadPlan
        )
    }

    @ViewBuilder
    private var liveBottomRegion: some View {
        if let card = visibleCard {
            interaction(card)
                // motion: Question card / permission card appearing
                .transition(
                    reduceMotion
                        ? AnyTransition.identity
                        : AnyTransition.asymmetric(insertion: CardMotion.appear, removal: CardMotion.dismiss))
        }

        AsyncDockView(model: model, hasBlockingCard: visibleCard != nil)

        if let checklist = model.stepChecklist {
            StepChecklistView(
                checklist: checklist,
                hasBlockingCard: visibleCard != nil,
                keyboardVisible: heights?.keyboard == true
            )
            // motion: Bottom area growing and shrinking
            .transition(.opacity)
        }

        // Keep the same field mounted as the keyboard moves. At accessibility sizes the
        // composer can span several rows, so it can scroll independently of the card.
        let limit = showsCard ? cardLayout?.composerLimit ?? composerHeight : composerHeight
        ScrollView {
            composerContents
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: {
                    composerHeight = $0
                }
        }
        .frame(height: min(limit, composerHeight))
        .scrollBounceBehavior(.basedOnSize)
        .scrollClipDisabled(composerHeight <= limit)
        .scrollDismissesKeyboard(.interactively)
    }

    private var composerContents: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            if let card = visibleCard, typing {
                Text(
                    card.kind == .permission
                        ? LocalizedStringKey("This will be sent after approval")
                        : LocalizedStringKey("This will be sent after the answer")
                )
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
                .lineLimit(1)
            }
            liveComposer
        }
    }

    @ViewBuilder private var liveComposer: some View {
        if let block = model.visibleComposerBlock {
            let actionTitle: LocalizedStringKey = block.canUpdateApp ? "Update App" : "Retry"
            let onAction: (() -> Void)? =
                block.canRetry ? onRetryConnection : (block.canUpdateApp ? onUpdateApp : nil)
            ComposerStrip(text: block.sentence, actionTitle: actionTitle, onAction: onAction) {
                ComposerTopRows(model: model)
            }
        } else if model.header.startupBlocked {
            ComposerStrip(
                text: String(
                    localized:
                        "\(model.header.agentName) is waiting at a screen. Continue in the terminal on your computer"),
                onAction: nil
            ) {
                ComposerTopRows(model: model)
            }
        } else if let restriction = model.header.capabilities.promptRestriction {
            ComposerStrip(text: restriction.sentence, onAction: nil) {
                ComposerTopRows(model: model)
            }
        } else {
            // states.md §2: until the notice shows (`visibleComposerBlock`), the composer stays as it was.
            SessionComposerView(
                model: model,
                picker: $picker,
                composerFocused: $composerFocused,
                mode: composerMode
            )
        }
    }
}

/// A card rises 8pt as it appears and sinks 4pt as it goes (motion.md).
@MainActor
private enum CardMotion {
    static let appear = AnyTransition.offset(y: CoveTheme.Motion.cardRise)
        .combined(with: .opacity)

    static let dismiss = AnyTransition.offset(y: CoveTheme.Motion.cardSink)
        .combined(with: .opacity)

}

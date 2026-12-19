import CoveKit
import SwiftUI

/// Renders all items inside a single `TimelineTurn` (`design/components.md` §6).
struct ChatTurnView: View {
    let turn: TimelineTurn
    let isLive: Bool
    /// Set while this running turn sits between two steps of its last process group: its line says so instead of the
    /// Working row (`ProcessGroupRow.betweenSteps`).
    var betweenSteps: String?
    /// Rewind and fork as the row under the finished turn offers them right now (nil when not offered).
    let onRewind: (() -> Void)?
    let onFork: (() -> Void)?
    @Binding var expandedTurns: Set<String>
    @Binding var expandedSteps: Set<String>
    @Binding var expandedPlanTOCs: Set<String>
    let onOpenReader: (SessionReaderDestination) -> Void
    let onOpenAttachment: (TimelineAttachment) -> Void
    let onOpenSession: (String) -> Void
    let onOpenTask: (String) -> Void
    var switches: [String: ModelSwitchLine] = [:]
    var receiptScroll: TimelineListScroll?
    var asyncReplyState: (TimelineAsyncMessage) -> TimelineAsyncReplyState? = { $0.replyState }
    var isAsyncDismissed: (String) -> Bool = { _ in false }
    var onReplyAsync: ((TimelineAsyncMessage) -> Void)?
    var onReopenAsync: ((String) -> Void)?

    @State private var stepCache = StepCache()
    @State private var replyCopied = false

    /// Expanding steps, scrolling and adjusting the composer leave the underlying turn unchanged.
    @MainActor private final class StepCache {
        private var previous: (items: [TimelineItem], groups: TimelineTurn.StepGroups)?

        func groups(for turn: TimelineTurn) -> TimelineTurn.StepGroups {
            if let previous, previous.items == turn.items { return previous.groups }
            let groups = turn.stepGroups()
            previous = (turn.items, groups)
            return groups
        }
    }

    var body: some View {
        // Closures handed to rows use these copies, not `self`, which would bring the turn's items with them.
        let openReader = onOpenReader
        let openSession = onOpenSession
        VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
            let steps = stepCache.groups(for: turn)
            let firstStepID = steps.firstID
            let live = isLive || !turn.isTerminal

            ForEach(turn.items) { item in
                switch item {
                case .userMessage(let id, let text, let origin, let attachments, let timestampISO):
                    if let change = switches[id] { ModelSwitchBanner(change: change) }
                    userMessageView(text: text, origin: origin, attachments: attachments, timestampISO: timestampISO)
                        .padding(
                            .bottom, item.id == turn.items.last?.id ? 0 : CoveTheme.Size.replyGap - CoveTheme.Space.s2)

                case .created, .toolCall, .reasoning, .commentary:
                    if let blocks = steps.blocks[item.id],
                        item.id == firstStepID || live || turn.durationSeconds == nil
                            || expandedTurns.contains(turn.id) || blocks.contains(where: \.staysVisible)
                    {
                        TurnStepsView(
                            turnID: turn.id,
                            blocks: blocks,
                            activity: turn.activity,
                            betweenSteps: betweenSteps,
                            showsDuration: item.id == firstStepID,
                            isLive: live,
                            durationSeconds: turn.durationSeconds,
                            expandedTurns: $expandedTurns,
                            expandedSteps: $expandedSteps,
                            onOpenToolReader: { openReader(.tool(step: $0)) },
                            onOpenSession: openSession
                        )
                    }

                case .agentMessage(_, let text, let isStreaming):
                    if !text.isEmpty {
                        ChatMarkdownView(markdown: text, streaming: isStreaming)
                    }

                case .asyncMessage(let message, let isStreaming):
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        if !message.text.isEmpty {
                            ChatMarkdownView(markdown: message.text, streaming: isStreaming)
                        }
                        asyncFooterView(message)
                    }

                case .planDocument(let id, let title, let markdown, let revised):
                    planBlockView(id: id, title: title, markdown: markdown, revised: revised)

                case .slashBanner(_, let kind, let text, let timestampISO):
                    slashBannerView(kind: kind, text: text, timestampISO: timestampISO)

                case .receipt(let receipt):
                    HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                        Image(systemName: "checkmark")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                            PeerLine(
                                text: receiptText(receipt), sessionID: receipt.peer?.id, onOpenSession: onOpenSession
                            )
                            .fixedSize(horizontal: false, vertical: true)
                            if case .answeredQuestions(let rows) = receipt.decision {
                                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                                    Text(questionAnswerText(row))
                                        .fixedSize(horizontal: false, vertical: true)
                                        .textSelection(.enabled)
                                }
                            }
                        }
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    .background {
                        if let receiptScroll {
                            TimelineListLine(scroll: receiptScroll, id: receipt.id, isReceipt: true)
                        }
                    }

                case .error(_, let name, let message):
                    ErrorCardView(
                        sentence: SessionProjector.turnFailureSentence(name: name, message: message),
                        details: SessionProjector.errorDetails(name: name, message: message)
                    )
                }
            }

            if let failure = turn.turnFailure {
                ErrorCardView(
                    sentence: SessionProjector.turnFailureSentence(name: failure.name, message: failure.message),
                    details: SessionProjector.errorDetails(name: failure.name, message: failure.message)
                )
            }

            // flows“Interrupt”: the result is written where the turn stopped, like a receipt.
            if turn.status == .interrupted {
                PeerLine(
                    text: turn.interruptedBy.map {
                        AttributedString(localized: "\($0.linkedTitle) interrupted this turn")
                    }
                        ?? AttributedString(localized: "This turn was interrupted"), sessionID: turn.interruptedBy?.id,
                    onOpenSession: onOpenSession
                )
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
            } else if turn.interruptionUnconfirmed {
                Text("Couldn't confirm the interruption")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }

            if !live && !turn.isCommand {
                let markdown = turn.replyMarkdown
                // Rewind and fork start from your message, so they come with turns that have its bubble.
                let rewind = startsWithBubble ? onRewind : nil
                let fork = startsWithBubble ? onFork : nil
                if !markdown.isEmpty || rewind != nil || fork != nil {
                    TurnActionsRow(markdown: markdown, copied: $replyCopied, onRewind: rewind, onFork: fork)
                }
            }
        }
    }

    @ViewBuilder
    private func asyncFooterView(_ message: TimelineAsyncMessage) -> some View {
        let state = asyncReplyState(message)
        let hasQuestions = !message.questions.isEmpty
        let dismissed = isAsyncDismissed(message.itemID)
        if let state {
            HStack(spacing: CoveTheme.Space.tight) {
                Image(
                    systemName: state == .answered
                        ? "checkmark" : state == .sending || state == .queued ? "clock" : "exclamationmark.circle"
                )
                .font(CoveTheme.Typography.footnote)
                Group {
                    switch state {
                    case .queued:
                        Text(hasQuestions ? String(localized: "Answer queued") : String(localized: "Reply queued"))
                    case .sending: Text("Sending answer")
                    case .answered: Text(hasQuestions ? String(localized: "Answered") : String(localized: "Replied"))
                    case .unconfirmed: Text("Delivery unconfirmed")
                    case .failed, .retryInQueue: Text("Couldn't send answer")
                    }
                }
                .font(CoveTheme.Typography.footnote)
            }
            .foregroundStyle(CoveTheme.Colors.text3)
        }
        if state?.allowsReply != false, !hasQuestions, let reply = onReplyAsync {
            Button {
                reply(message)
            } label: {
                Label("Reply", systemImage: "arrowshape.turn.up.left")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
        } else if state?.allowsReply != false, hasQuestions, dismissed, let reopen = onReopenAsync {
            let itemID = message.itemID
            Button {
                reopen(itemID)
            } label: {
                Label("Answer", systemImage: "arrowshape.turn.up.left")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
        }
    }

    @ViewBuilder
    private func userMessageView(
        text: String,
        origin: TimelineMessageOrigin,
        attachments: [TimelineAttachment],
        timestampISO: String
    ) -> some View {
        let clock = TimeFormatter.clockTime(iso: timestampISO)
        let openSession = onOpenSession
        let openTask = onOpenTask
        switch origin {
        case .agent(let sessionID, let label):
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                HStack(spacing: CoveTheme.Space.tight) {
                    Image(systemName: "arrow.turn.down.right")
                        .font(CoveTheme.Typography.footnote)
                    if let sessionID {
                        Button(label ?? sessionID) {
                            openSession(sessionID)
                        }
                        .font(CoveTheme.Typography.footnoteMedium)
                        .frame(minHeight: CoveTheme.Size.hit)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .buttonStyle(.cove)
                    } else if let label {
                        Text(label).font(CoveTheme.Typography.footnoteMedium)
                    }
                    if !clock.isEmpty {
                        Text(verbatim: clock).font(CoveTheme.Typography.footnote).fixedSize()
                    }
                }
                .foregroundStyle(CoveTheme.Colors.text3)

                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    if attachments.contains(where: \.isImage) {
                        AttachmentRow(
                            attachments: attachments.filter(\.isImage), onOpen: onOpenAttachment, anchor: .leading)
                    }
                    if !text.isEmpty {
                        Text(verbatim: text)
                            .font(CoveTheme.Typography.chat)
                            .foregroundStyle(CoveTheme.Colors.prose)
                    }
                    AttachmentFileRows(attachments: attachments, onOpen: onOpenAttachment)
                }
                .padding(.leading, CoveTheme.Space.s1Half)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(CoveTheme.Colors.hair)
                        .frame(width: CoveTheme.Size.selectedStroke)
                }
            }

        default:
            VStack(alignment: .trailing, spacing: CoveTheme.Space.tight) {
                if case .task(let taskID, let name) = origin {
                    Button {
                        openTask(taskID)
                    } label: {
                        Label(
                            String(localized: "Scheduled task \"\(name ?? taskID)\""),
                            systemImage: "calendar.badge.clock"
                        )
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(minHeight: CoveTheme.Size.hit)
                    }
                    .buttonStyle(.cove)
                }
                UserBubbleView(
                    text: text,
                    attachments: attachments,
                    deviceLabel: senderLabel(origin),
                    onOpenAttachment: onOpenAttachment
                )
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    /// The turn opens with a message drawn as a bubble (`userMessageView`): any origin but another agent's.
    private var startsWithBubble: Bool {
        for item in turn.items {
            guard case .userMessage(_, _, let origin, _, _) = item else { continue }
            if case .agent = origin { return false }
            return true
        }
        return false
    }

    /// Who sent it, when it is not you on this device (components §6).
    private func senderLabel(_ origin: TimelineMessageOrigin) -> String? {
        switch origin {
        case .you(let device): device
        case .terminal: String(localized: "Terminal")
        case .task, .agent, .system: nil
        }
    }

    @ViewBuilder
    private func planBlockView(id: String, title: String, markdown: String, revised: Bool) -> some View {
        if revised {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "doc.plaintext")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                Text("Plan · changes requested")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        } else {
            let toc = MarkdownOutline.tableOfContents(markdown)
            let showAll = expandedPlanTOCs.contains(id)
            let tocs = $expandedPlanTOCs
            let openReader = onOpenReader
            let visibleTOC = showAll ? toc : Array(toc.prefix(6))

            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "doc.plaintext")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Text(title.isEmpty ? String(localized: "Plan") : title)
                        .font(CoveTheme.Typography.headline)
                        .foregroundStyle(CoveTheme.Colors.text)
                }

                if !visibleTOC.isEmpty {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        ForEach(visibleTOC) { heading in
                            Text(heading.text)
                                .font(CoveTheme.Typography.subheadline)
                                .foregroundStyle(CoveTheme.Colors.text2)
                                .padding(.leading, heading.level > 2 ? CoveTheme.Space.s1Half : 0)
                                .lineLimit(1)
                        }
                    }
                }

                HStack {
                    if toc.count > 6 {
                        Button {
                            if showAll {
                                tocs.wrappedValue.remove(id)
                            } else {
                                tocs.wrappedValue.insert(id)
                            }
                        } label: {
                            Text(
                                showAll
                                    ? String(localized: "Show less")
                                    : String(localized: "\(toc.count - 6) more")
                            )
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        .buttonStyle(.cove)
                    }
                    Spacer()
                    Button {
                        openReader(.plan(title: title, markdown: markdown))
                    } label: {
                        HStack(spacing: CoveTheme.Space.tight) {
                            Text("Read in full")
                                .font(CoveTheme.Typography.footnoteMedium)
                            Image(systemName: "chevron.right")
                                .font(CoveTheme.Typography.footnote)
                        }
                        .foregroundStyle(CoveTheme.Colors.text)
                    }
                    .buttonStyle(.cove)
                }
            }
            .padding(CoveTheme.Space.s1Half)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            .overlay {
                RoundedRectangle(cornerRadius: CoveTheme.Radius.card)
                    .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
            }
        }
    }

    /// components §6 “The agent's own commands”: the line's words come before its rules (foundations §Truncation):
    /// whole when they fit, cut in the middle when the line can't hold them, the time never.
    private func slashBannerView(kind: String, text: String, timestampISO: String) -> some View {
        let clock = TimeFormatter.clockTime(iso: timestampISO)
        let label =
            switch kind {
            case "compact": String(localized: "Compacted the context")
            case "clear": String(localized: "Cleared the context")
            case "goal": text.isEmpty ? String(localized: "Cleared the goal") : String(localized: "Goal: \(text)")
            default: text.isEmpty ? kind : text
            }
        return HStack(spacing: CoveTheme.Space.s1) {
            Rectangle().fill(CoveTheme.Colors.hair).frame(minWidth: CoveTheme.Space.s2).frame(
                height: CoveTheme.Size.hairline)
            HStack(spacing: CoveTheme.Space.tight) {
                Text(label)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !clock.isEmpty {
                    Text(verbatim: "· \(clock)").fixedSize()
                }
            }
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text3)
            .layoutPriority(1)
            Rectangle().fill(CoveTheme.Colors.hair).frame(minWidth: CoveTheme.Space.s2).frame(
                height: CoveTheme.Size.hairline)
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    /// One question of an answered set under its receipt: the question, then the answer (“Not answered” when skipped).
    private func questionAnswerText(_ row: TimelineReceipt.QuestionAnswer) -> AttributedString {
        var answer = AttributedString(row.answer ?? String(localized: "Not answered"))
        answer.foregroundColor = CoveTheme.Colors.text2
        return AttributedString(row.question) + AttributedString("  ") + answer
    }

    /// components §6“Receipts”: “Allowed once · Mac · 08:55”, “Selected ‘Put on the envelope’ · iPhone · 09:30”, “Denied · Terminal · 09:02”.
    private func receiptText(_ receipt: TimelineReceipt) -> AttributedString {
        let decision: String
        switch receipt.decision {
        case .allowedOnce: decision = String(localized: "Allowed once")
        case .chose(let labels): decision = String(localized: "Chose \(labels.formatted(.list(type: .and)))")
        case .answeredQuestions: decision = String(localized: "Answered")
        case .answered(let text): decision = String(localized: "Answered: \(text)")
        case .denied(nil): decision = String(localized: "Denied")
        case .denied(let reason?): decision = String(localized: "Denied: \(reason)")
        case .filled(let title): decision = String(localized: "Filled in \(title)")
        case .notAnswered: decision = String(localized: "Not answered")
        case .cancelled: decision = String(localized: "Request cancelled")
        case .cancelledBecause(let cause):
            switch cause {
            case .sessionClosed: decision = String(localized: "Request cancelled · Session closed")
            case .hostRemoved: decision = String(localized: "Request cancelled · Device removed")
            case .interrupted: decision = String(localized: "Request cancelled · Turn interrupted")
            case .turnEnded: decision = String(localized: "Request cancelled · Turn ended")
            }
        }
        let source: AttributedString? =
            switch receipt.source {
            case .named(let name): AttributedString(name)
            case .peer(let peer): peer.linkedTitle
            case .terminal: AttributedString(localized: "Terminal")
            case .timeout: AttributedString(localized: "Timed out")
            case nil: nil
            }
        var line = AttributedString(decision)
        if let source, !source.characters.isEmpty {
            line += AttributedString(" · ")
            line += source
        }
        let clock = TimeFormatter.clockTime(iso: receipt.timestampISO)
        if !clock.isEmpty { line += AttributedString(" ·\u{a0}" + clock) }
        return line
    }
}

extension TimelineReceipt {
    fileprivate var peer: SessionPeer? {
        if case .peer(let peer) = source { return peer }
        return nil
    }
}

struct ModelSwitchBanner: View {
    let change: ModelSwitchLine

    var body: some View {
        let time = TimeFormatter.clockTime(date: change.at)
        Text(String(localized: "Switched to \(change.label) · \(time)"))
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text3)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
    }
}

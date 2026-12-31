import AgentBridgeKit
import Foundation

extension SessionProjector {
    static func projectTurns(
        backgroundCalls: [String: String],
        creationsByItem: [String: [SessionCreation]],
        snapshot: SessionSnapshot?,
        interactionsByID: [String: Interaction],
        asyncReplies: [String: TimelineAsyncReplyState] = [:],
        header: SessionHeaderProjection,
        streamedTexts: [String: StreamedText],
        sessionTitles: [String: String],
        taskNames: [String: String],
        deviceNames: [String: String],
        agentName: String,
        localDeviceID: String?
    ) -> [TimelineTurn] {
        guard let snapshot else { return [] }
        let waiting = Set(snapshot.interactions.filter(\.state.isOpen).compactMap(\.toolCall))
        let itemsByTurn = Dictionary(
            grouping: mainTimelineItems(snapshot.items, creationsByItem: creationsByItem),
            by: \.turn
        )
        let resolvedByTurn = Dictionary(
            grouping: snapshot.interactions.filter { !$0.state.isOpen && $0.resolution != nil },
            by: \.turn
        )
        let openInteractionTurns = Set(snapshot.interactions.filter(\.state.isOpen).map(\.turn))
        let hasActiveTailError =
            header.dotState == .error
            && (!(header.errorName ?? "").isEmpty || !(header.errorMessage ?? "").isEmpty)
        let tailName = header.errorName ?? ""
        let tailMessage = header.errorMessage ?? ""

        let prelim = snapshot.turns.map { turn in
            buildTurn(
                turn,
                rawItems: itemsByTurn[turn.id] ?? [],
                resolvedInteractions: resolvedByTurn[turn.id] ?? [],
                openInteractionTurns: openInteractionTurns,
                waiting: waiting,
                backgroundCalls: backgroundCalls,
                creationsByItem: creationsByItem,
                interactionsByID: interactionsByID,
                asyncReplies: asyncReplies,
                streamedTexts: streamedTexts,
                sessionTitles: sessionTitles,
                taskNames: taskNames,
                deviceNames: deviceNames,
                agentName: agentName,
                localDeviceID: localDeviceID
            )
        }

        let tailShown =
            hasActiveTailError && !prelim.contains(where: { $0.showsError(name: tailName, message: tailMessage) })
        let lastIndex = prelim.count - 1
        return zip(snapshot.turns, prelim).enumerated().map { index, pair in
            let (abpTurn, projected) = pair
            guard projected.isTerminal, projected.status == .failed,
                !projected.items.contains(where: {
                    if case .error = $0 { return true }
                    return false
                })
            else { return projected }
            if tailShown, abpTurn.error == nil, index == lastIndex { return projected }
            let errName = abpTurn.error?.name ?? ""
            let errMessage = abpTurn.error?.message ?? ""
            if tailShown,
                errorsMatch(name: errName, message: errMessage, otherName: tailName, otherMessage: tailMessage)
            {
                return projected
            }
            return TimelineTurn(
                id: projected.id,
                inputID: projected.inputID,
                position: projected.position,
                status: projected.status,
                startedAtISO: projected.startedAtISO,
                endedAtISO: projected.endedAtISO,
                durationSeconds: projected.durationSeconds,
                items: projected.items,
                hasUserMessage: projected.hasUserMessage,
                startsWithPrompt: projected.startsWithPrompt,
                interruptionRequested: projected.interruptionRequested,
                interruptedBy: projected.interruptedBy,
                activity: projected.activity,
                hasOpenInteraction: projected.hasOpenInteraction,
                turnFailure: TimelineTurnFailure(name: errName, message: errMessage)
            )
        }
    }

    private static func buildTurn(
        _ turn: Turn,
        rawItems: [Item],
        resolvedInteractions: [Interaction],
        openInteractionTurns: Set<String>,
        waiting: Set<String>,
        backgroundCalls: [String: String],
        creationsByItem: [String: [SessionCreation]],
        interactionsByID: [String: Interaction],
        asyncReplies: [String: TimelineAsyncReplyState],
        streamedTexts: [String: StreamedText],
        sessionTitles: [String: String],
        taskNames: [String: String],
        deviceNames: [String: String],
        agentName: String,
        localDeviceID: String?
    ) -> TimelineTurn {
        var projectedItems: [TimelineItem] = []
        var inputID = turn.input
        var emittedInteractionIDs: Set<String> = []
        var hasUserMessage = false
        let hasOpenInteraction = openInteractionTurns.contains(turn.id)
        let projectedStatus = projectTurnStatus(turn.status, ended: turn.endedAt != nil)
        let isTerminal =
            !hasOpenInteraction
            && (projectedStatus == .completed || projectedStatus == .interrupted
                || projectedStatus == .failed || (projectedStatus == .unknown && turn.endedAt != nil))

        let lastProcessIndex = rawItems.lastIndex { item in
            if creationsByItem[item.id]?.isEmpty == false { return true }
            guard item.hidden != true else { return false }
            switch item.body {
            case .toolCall, .reasoning: return true
            case .agentMessage(let message):
                return message.delivery != .async && message.phase == .commentary
            default: return false
            }
        }

        for (index, item) in rawItems.enumerated() {
            if inputID == nil, item.hidden != true, case .userMessage(let message) = item.body {
                inputID = message.inputID
            }
            let nextVisibleAt = rawItems[(index + 1)...].first { $0.hidden != true }?.createdAt
            let projected =
                item.hidden == true
                ? nil
                : projectItem(
                    item,
                    streamed: streamedTexts[item.id],
                    waiting: waiting.contains(item.id),
                    interactionsByID: interactionsByID,
                    sessionTitles: sessionTitles,
                    taskNames: taskNames,
                    deviceNames: deviceNames,
                    agentName: agentName,
                    localDeviceID: localDeviceID,
                    emittedInteractionIDs: &emittedInteractionIDs,
                    beforeLastProcess: lastProcessIndex.map { index < $0 } ?? false,
                    reasoningEndISO: nextVisibleAt?.rawValue ?? (isTerminal ? turn.endedAt?.rawValue : nil),
                    asyncReplies: asyncReplies
                )
            if case .userMessage = projected {
                hasUserMessage = true
            }
            // A command and the compaction or boundary it produced share one line.
            if let command = projected?.command, command == projectedItems.first?.command { continue }
            appendItem(
                projected, backgroundID: backgroundCalls[item.id], creations: creationsByItem[item.id],
                to: &projectedItems)
        }

        for interaction in resolvedInteractions where !emittedInteractionIDs.contains(interaction.id) {
            if let receipt = projectReceipt(
                interaction, deviceNames: deviceNames, sessionTitles: sessionTitles, agentName: agentName)
            {
                projectedItems.append(.receipt(receipt))
            }
        }

        let durationSeconds: Double?
        if isTerminal {
            if let durationMs = turn.durationMs {
                durationSeconds = max(0, Double(durationMs) / 1000)
            } else if let endISO = turn.endedAt?.rawValue ?? rawItems.last?.updatedAt?.rawValue
                ?? rawItems.last?.createdAt.rawValue,
                let startDate = TimeFormatter.parseISO8601(turn.startedAt.rawValue),
                let endDate = TimeFormatter.parseISO8601(endISO)
            {
                durationSeconds = max(0, endDate.timeIntervalSince(startDate))
            } else {
                durationSeconds = 0
            }
        } else {
            durationSeconds = nil
        }

        return TimelineTurn(
            id: turn.id,
            inputID: hasUserMessage ? inputID : nil,
            position: turn.pos,
            status: projectedStatus,
            startedAtISO: turn.startedAt.rawValue,
            endedAtISO: turn.endedAt?.rawValue,
            durationSeconds: durationSeconds,
            items: projectedItems,
            hasUserMessage: hasUserMessage,
            startsWithPrompt: turn.wake == nil && startsWithPrompt(rawItems),
            interruptionRequested: turn.interrupt != nil,
            interruptedBy: operatorPeer(turn.interrupt, titles: sessionTitles),
            activity: !isTerminal
                ? currentActivity(
                    rawItems.filter { $0.hidden != true }, waiting: waiting, interactions: interactionsByID) : nil,
            hasOpenInteraction: hasOpenInteraction
        )
    }

    /// A prompt can render as a command line. Check the actual first visible item before projection.
    private static func startsWithPrompt(_ items: [Item]) -> Bool {
        guard let first = items.first(where: { $0.hidden != true }), case .userMessage(let message) = first.body
        else { return false }
        return message.delivery != .steer && message.origin != .agent && message.origin != .system
            && first.ext?["_cove"]?["from"]?["kind"]?.stringValue != "agent"
    }

    private static func projectTurnStatus(_ status: TurnStatus, ended: Bool) -> TimelineTurn.Status {
        switch status {
        case .running: return .running
        case .completed: return .completed
        case .interrupted: return .interrupted
        case .failed: return .failed
        case .unknown: return .unknown
        default: return ended ? .unknown : .running
        }
    }

    private static func commandLine(
        _ message: ItemBody.UserMessage, origin: TimelineMessageOrigin, item: Item
    ) -> TimelineItem? {
        switch origin {
        case .you, .terminal: break
        default: return nil
        }
        guard message.delivery != .steer,
            let input = SlashInput(message.text.trimmingCharacters(in: .whitespacesAndNewlines)),
            let command = TimelineCommand(rawValue: input.name)
        else { return nil }
        return .slashBanner(
            id: item.id, kind: command.rawValue, text: command == .goal ? input.args ?? "" : "",
            timestampISO: item.createdAt.rawValue)
    }

    static func projectItem(
        _ item: Item,
        streamed: StreamedText?,
        waiting: Bool,
        interactionsByID: [String: Interaction],
        sessionTitles: [String: String],
        taskNames: [String: String],
        deviceNames: [String: String],
        agentName: String,
        localDeviceID: String?,
        emittedInteractionIDs: inout Set<String>,
        beforeLastProcess: Bool = false,
        reasoningEndISO: String? = nil,
        asyncReplies: [String: TimelineAsyncReplyState] = [:]
    ) -> TimelineItem? {
        switch item.body {
        case .userMessage(let message):
            let origin = projectOrigin(
                message: message,
                ext: item.ext,
                sessionTitles: sessionTitles,
                taskNames: taskNames,
                deviceNames: deviceNames,
                localDeviceID: localDeviceID
            )
            let delivery = EventDelivery(item.ext)
            if delivery == nil, let command = commandLine(message, origin: origin, item: item) { return command }
            let attachments = (message.attachments ?? []).enumerated().map { idx, att in
                TimelineAttachment(
                    id: "\(item.id)-att-\(idx)",
                    ref: att.ref,
                    name: att.name ?? "attachment",
                    mime: att.mime,
                    isImage: att.kind.normalized == .image,
                    sizeBytes: nil
                )
            }
            return .userMessage(
                id: item.id,
                text: delivery?.text ?? letterText(message.text, ext: item.ext),
                origin: origin,
                attachments: attachments,
                timestampISO: item.createdAt.rawValue, events: delivery?.events ?? []
            )

        case .agentMessage(let message):
            let combined =
                (streamed?.field == .text) ? (message.text + (streamed?.text ?? "")) : message.text
            let live = !item.final || streamed != nil
            if message.delivery == .async {
                let questions = (message.questions ?? []).map {
                    TimelineAsyncQuestion(title: $0.title, options: $0.options ?? [])
                }
                return .asyncMessage(
                    TimelineAsyncMessage(
                        itemID: item.id,
                        text: combined,
                        questions: questions,
                        replyState: asyncReplies[item.id]
                    ),
                    isStreaming: live
                )
            }
            if message.phase == .commentary || (message.phase == nil && beforeLastProcess) {
                return .commentary(id: item.id, text: combined, isStreaming: live)
            }
            return .agentMessage(id: item.id, text: combined, isStreaming: live)

        case .reasoning(let reasoning):
            let raw =
                (streamed?.field == .text) ? ((reasoning.text ?? "") + (streamed?.text ?? "")) : (reasoning.text ?? "")
            let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            let inferredMs: Int?
            if let durationMs = reasoning.durationMs {
                inferredMs = durationMs
            } else if let endISO = reasoningEndISO,
                let startDate = TimeFormatter.parseISO8601(item.createdAt.rawValue),
                let endDate = TimeFormatter.parseISO8601(endISO)
            {
                inferredMs = max(0, Int(round(endDate.timeIntervalSince(startDate) * 1000)))
            } else {
                inferredMs = nil
            }
            return .reasoning(
                id: item.id,
                text: text,
                isSummary: reasoning.summary,
                durationMs: inferredMs,
                isStreaming: !item.final || streamed != nil,
                startedAtISO: item.createdAt.rawValue
            )

        case .toolCall(let call):
            let projected = projectToolCall(
                item: item,
                call: call,
                waiting: waiting || call.interaction.flatMap { interactionsByID[$0] }?.state.isOpen == true,
                streamed: streamed,
                sessionTitles: sessionTitles
            )
            return .toolCall(projected)

        case .planDocument(let plan):
            let heading = MarkdownOutline.tableOfContents(plan.text).first?.text ?? ""
            let revised = plan.status?.normalized == .rejected || plan.status?.normalized == .superseded
            return .planDocument(id: item.id, title: heading, markdown: plan.text, revised: revised)

        case .compaction:
            return .slashBanner(
                id: item.id, kind: "compact", text: item.fallback, timestampISO: item.createdAt.rawValue)

        case .boundary(let boundary):
            return .slashBanner(
                id: item.id,
                kind: boundary.kind.rawValue,
                text: item.fallback,
                timestampISO: item.createdAt.rawValue
            )

        case .notice(let notice):
            return .slashBanner(
                id: item.id,
                kind: notice.name ?? "notice",
                text: notice.text,
                timestampISO: item.createdAt.rawValue
            )

        case .error(let body):
            return .error(id: item.id, name: body.name, message: body.message)

        case .interaction(let interactionID):
            emittedInteractionIDs.insert(interactionID)
            guard let interaction = interactionsByID[interactionID],
                let receipt = projectReceipt(
                    interaction, deviceNames: deviceNames, sessionTitles: sessionTitles, agentName: agentName)
            else {
                return nil
            }
            return .receipt(receipt)

        case .backgroundEvent: return nil
        case .configChanged, .card, .unknown:
            guard !item.fallback.isEmpty else { return nil }
            return .slashBanner(id: item.id, kind: "info", text: item.fallback, timestampISO: item.createdAt.rawValue)
        }
    }
}

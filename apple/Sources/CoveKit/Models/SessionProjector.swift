import AgentBridgeKit
import Foundation

/// Full projected session state produced by ``SessionProjector`` for SwiftUI consumption (C11).
public struct ProjectedSessionDetail: Hashable, Sendable {
    public let header: SessionHeaderProjection
    public let turns: [TimelineTurn]
    public let sendingMessages: [SendingMessageProjection]
    public let pendingCard: PendingInteractionCard?
    public let stepChecklist: StepChecklistProjection?
    public let asyncQuestions: [TimelineAsyncMessage]
    public let queuedInputs: [QueuedInputProjection]
    public let hasMoreBefore: Bool
    public let beforeCursor: String?
    public let forkedFrom: SessionForkOrigin?
    let creationsByItem: [String: [SessionCreation]]

    public init(
        header: SessionHeaderProjection,
        turns: [TimelineTurn],
        sendingMessages: [SendingMessageProjection] = [],
        pendingCard: PendingInteractionCard?,
        stepChecklist: StepChecklistProjection? = nil,
        asyncQuestions: [TimelineAsyncMessage] = [],
        queuedInputs: [QueuedInputProjection],
        hasMoreBefore: Bool,
        beforeCursor: String?,
        forkedFrom: SessionForkOrigin? = nil,
        creationsByItem: [String: [SessionCreation]] = [:]
    ) {
        self.header = header
        self.turns = turns
        self.sendingMessages = sendingMessages
        self.pendingCard = pendingCard
        self.stepChecklist = stepChecklist
        self.asyncQuestions = asyncQuestions
        self.queuedInputs = queuedInputs
        self.hasMoreBefore = hasMoreBefore
        self.beforeCursor = beforeCursor
        self.forkedFrom = forkedFrom
        self.creationsByItem = creationsByItem
    }

    public var canResumeFirstQueuedInput: Bool {
        !queuedInputs.isEmpty && header.queuePause == .paused
    }
}

/// Pure, stateless projector translating ABP ``SessionSnapshot`` + ``CoveSession`` into CoveKit view models.
public enum SessionProjector {
    public static func project(
        domainID: String,
        sessionID: String,
        snapshot: SessionSnapshot?,
        coveSession: CoveSession?,
        status: SessionStatus?,
        streamedTexts: [String: StreamedText],
        localSending: [SendingMessageProjection] = [],
        deviceName: String,
        deviceOnline: Bool,
        domainReachable: Bool,
        sessionTitles: [String: String] = [:],
        taskNames: [String: String] = [:],
        deviceNames: [String: String] = [:],
        creations: [SessionCreation] = [],
        localDeviceID: String? = nil,
        background: SessionBackground? = nil,
        cached: Bool = false
    ) -> ProjectedSessionDetail {
        let header = projectHeader(
            domainID: domainID,
            sessionID: sessionID,
            snapshot: snapshot,
            coveSession: coveSession,
            status: status,
            titles: sessionTitles,
            deviceName: deviceName,
            deviceOnline: deviceOnline,
            domainReachable: domainReachable,
            cached: cached
        )

        let interactionsByID: [String: Interaction] = Dictionary(
            (snapshot?.interactions ?? []).map { ($0.id, $0) },
            uniquingKeysWith: { _, latest in latest }
        )

        let index = background?.index ?? snapshot.map { BackgroundIndex(BackgroundSnapshot($0)) }
        // Locate each creation once on the complete timeline before splitting it by parent.
        let creationsByItem = creationsAfterItems(creations, items: snapshot?.items ?? [])
        let asyncReplies = projectAsyncReplyStates(snapshot: snapshot)
        let turns = projectTurns(
            backgroundCalls: index?.calls ?? [:],
            creationsByItem: creationsByItem,
            snapshot: snapshot,
            interactionsByID: interactionsByID,
            asyncReplies: asyncReplies,
            streamedTexts: streamedTexts,
            sessionTitles: sessionTitles,
            taskNames: taskNames,
            deviceNames: deviceNames,
            agentName: header.agentName,
            localDeviceID: localDeviceID
        )

        let pendingInteraction = (background?.snapshot.interactions ?? snapshot?.interactions)?.first(where: {
            $0.state.isOpen
        })
        let pendingCard = pendingInteraction.map {
            let plan = latestPlanText(for: $0, in: snapshot?.items ?? [], index: index)
            return projectCard($0, worktreePath: header.worktreePath, fallbackPlan: plan)
        }

        let sendingMessages = projectSendingMessages(
            snapshot: snapshot,
            turnsEmpty: turns.isEmpty,
            agentName: header.agentName,
            deviceName: header.deviceName,
            localSending: localSending
        )

        let queuedInputs = projectQueuedInputs(
            snapshot: snapshot,
            canSteer: header.capabilities.canSteer && pendingCard == nil && header.isWorking
                && header.queuePause == nil,
            turnsEmpty: turns.isEmpty
        )

        let stepChecklist = snapshot.flatMap(projectStepChecklist(snapshot:))
        let asyncQuestions: [TimelineAsyncMessage] = turns.flatMap { turn in
            turn.items.compactMap { item -> TimelineAsyncMessage? in
                guard case .asyncMessage(let message, _) = item,
                    !message.questions.isEmpty, message.replyState == nil
                else { return nil }
                return message
            }
        }

        return ProjectedSessionDetail(
            header: header,
            turns: turns,
            sendingMessages: sendingMessages,
            pendingCard: pendingCard,
            stepChecklist: stepChecklist,
            asyncQuestions: asyncQuestions,
            queuedInputs: queuedInputs,
            hasMoreBefore: snapshot?.hasMoreBefore ?? false,
            beforeCursor: snapshot?.before,
            forkedFrom: forkOrigin(snapshot?.session.origin, sessionTitles: sessionTitles, fallback: header.agentName),
            creationsByItem: creationsByItem
        )
    }

    private static func projectHeader(
        domainID: String,
        sessionID: String,
        snapshot: SessionSnapshot?,
        coveSession: CoveSession?,
        status: SessionStatus?,
        titles: [String: String],
        deviceName: String,
        deviceOnline: Bool,
        domainReachable: Bool,
        cached: Bool
    ) -> SessionHeaderProjection {
        let abpSession = snapshot?.session
        let summary = coveSession?.summary
        let caps = abpSession?.capabilities ?? Capabilities()
        let isArchived = (coveSession?.archivedAt ?? abpSession?.archivedAt) != nil
        let sessionState = abpSession?.state ?? summary?.state
        let pendingCount =
            snapshot?.interactions.filter(\.state.isOpen).count ?? summary?.pendingInteractions ?? 0

        let dotState: SessionDotState
        if let state = sessionState {
            let lastAt = (abpSession?.lastActivityAt ?? summary?.lastActivityAt)?.rawValue ?? ""
            dotState = SessionStatusRules.dotState(
                sessionState: state,
                pendingInteractions: pendingCount,
                lastActivityAt: lastAt,
                seenAt: coveSession?.seenAt?.rawValue,
                domainReachable: true,
                deviceOnline: true,
                archived: isArchived, background: abpSession == nil ? coveSession?.background : nil
            )
        } else {
            dotState = .none
        }

        let prompt = "session.prompt@1"
        let promptReasons = abpSession?.withheld?.first { $0.capability == prompt }?.reasons ?? []
        let hasPromptCap = abpSession == nil || caps[prompt] != nil
        let hasChat = hasPromptCap || !promptReasons.contains("not_supported_by_agent")
        let promptRestriction: SessionPromptRestriction?
        if hasPromptCap || !hasChat {
            promptRestriction = nil
        } else if promptReasons.contains("version_unknown") {
            promptRestriction = .versionUnknown
        } else if promptReasons.contains("untested_version") {
            promptRestriction = .untestedVersion
        } else {
            promptRestriction = .readOnly
        }
        let capabilities = SessionCapabilitiesSummary(
            hasChat: hasChat,
            promptRestriction: promptRestriction,
            canEditQueue: caps["session.queue_edit@1"] != nil,
            canSteer: caps["session.steering@1"] != nil,
            canRewind: caps["session.rewind@1"] != nil,
            canFork: caps["session.fork@1"] != nil,
            canInterrupt: caps["session.interrupt@1"] != nil,
            canSetMeta: caps["session.meta@1"] != nil,
            canUseCommands: caps["session.commands@1"] != nil,
            attachmentCapability: AttachmentCapability.from(capabilities: caps)
        )

        let configOptions = (abpSession?.config ?? []).map(projectConfigOption)
        let slashCommands = (abpSession?.commands ?? [])
            .map {
                SessionSlashCommand(
                    name: $0.name, description: $0.description, inputHint: $0.inputHint,
                    interactive: $0.interactive == true)
            }

        let activityDetail: String?
        if case .value(let detail) = status?.activityDetail {
            activityDetail = detail.text
        } else {
            activityDetail = nil
        }

        let workspace = abpSession?.workspace ?? summary?.workspace
        let branch = coveSession?.worktree?.branch ?? workspace?.branch ?? ""
        let repoName = workspace?.projectName ?? deviceName

        return SessionHeaderProjection(
            sessionID: sessionID,
            domainID: domainID,
            title: abpSession?.title ?? summary?.title ?? "",
            agentID: abpSession?.agent.id ?? summary?.agent.id ?? "",
            agentName: abpSession?.agent.name ?? summary?.agent.name ?? abpSession?.agent.id ?? "",
            workspaceID: workspace?.id,
            repoName: repoName,
            branch: branch,
            worktreePath: coveSession?.worktree?.path,
            deviceID: coveSession?.device ?? abpSession?.host?.id ?? "",
            deviceName: deviceName,
            deviceOnline: deviceOnline,
            domainReachable: domainReachable,
            isArchived: isArchived,
            archivedAt: (coveSession?.archivedAt ?? abpSession?.archivedAt)?.rawValue,
            closedBy: operatorPeer(abpSession?.close ?? summary?.close, titles: titles),
            isResumable: abpSession.map { $0.resumable ?? ($0.native != nil) } ?? true,
            branchGone: coveSession?.branchGone ?? false,
            isStarting: sessionState?.presence.normalized == .starting,
            startupBlocked: sessionState?.startupBlocked == true && pendingCount == 0 && !isArchived,
            dotState: dotState,
            isWorking: dotState == .running
                && (sessionState?.activity == .working || sessionState?.presence == .starting),
            activityDetail: activityDetail,
            workingSinceISO: sessionState?.since.rawValue,
            errorName: sessionState?.error?.name,
            errorMessage: sessionState?.error?.message,
            goalText: abpSession?.activeGoalText,
            queuePause: queuePause(abpSession?.queuePaused),
            configOptions: configOptions,
            slashCommands: slashCommands,
            capabilities: capabilities,
            isCached: cached
        )
    }

    private static func queuePause(_ pause: QueuePaused?) -> SessionQueuePause? {
        switch pause?.reason {
        case nil: nil
        case .sendFailed, .deliveryUnknown: .awaitsResend
        default: .paused
        }
    }

    internal static func projectConfigOption(_ option: ConfigOption) -> SessionConfigOption {
        let category: SessionConfigOption.Category
        switch option.category.normalized {
        case .model: category = .model
        case .effort: category = .effort
        case .mode: category = .mode
        default: category = .other
        }
        let choices = (option.choices ?? []).map { choice in
            SessionConfigChoice(
                value: choice.value,
                label: choice.label ?? choice.value,
                description: choice.description,
                fullAccess: choice.fullAccess == true
            )
        }
        return SessionConfigOption(
            id: option.id,
            category: category,
            label: option.label,
            value: option.value,
            choices: choices,
            settable: option.settable
        )
    }

    private static func projectTurns(
        backgroundCalls: [String: String],
        creationsByItem: [String: [SessionCreation]],
        snapshot: SessionSnapshot?,
        interactionsByID: [String: Interaction],
        asyncReplies: [String: TimelineAsyncReplyState] = [:],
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
        return snapshot.turns.map { turn in
            let rawItems = itemsByTurn[turn.id] ?? []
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
                appendItem(
                    projected, backgroundID: backgroundCalls[item.id], creations: creationsByItem[item.id],
                    to: &projectedItems)
            }

            for interaction in resolvedByTurn[turn.id] ?? [] where !emittedInteractionIDs.contains(interaction.id) {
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
                interruptionRequested: turn.interrupt != nil,
                interruptedBy: operatorPeer(turn.interrupt, titles: sessionTitles),
                activity: !isTerminal
                    ? currentActivity(
                        rawItems.filter { $0.hidden != true }, waiting: waiting, interactions: interactionsByID) : nil,
                hasOpenInteraction: hasOpenInteraction
            )
        }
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
                text: letterText(message.text, ext: item.ext),
                origin: origin,
                attachments: attachments,
                timestampISO: item.createdAt.rawValue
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

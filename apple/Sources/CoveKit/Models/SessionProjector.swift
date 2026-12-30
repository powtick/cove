import AgentBridgeKit
import Foundation

/// Full projected session state produced by ``SessionProjector`` for SwiftUI consumption (C11).
public struct ProjectedSessionDetail: Hashable, Sendable {
    public let header: SessionHeaderProjection
    public let turns: [TimelineTurn]
    public let sendingMessages: [SendingMessageProjection]
    public let pendingCard: PendingInteractionCard?
    public let stepChecklist: StepChecklistProjection?
    let asyncReplies: [String: TimelineAsyncReplyState]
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
        asyncReplies: [String: TimelineAsyncReplyState] = [:],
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
        self.asyncReplies = asyncReplies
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
        devicePlatform: Device.Platform = .linux,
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
            devicePlatform: devicePlatform,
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
            header: header,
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
            return projectCard(
                $0, worktreePath: header.worktreePath, fallbackPlan: plan,
                capabilities: background?.snapshot.capabilities ?? snapshot?.session.capabilities)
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
                    !message.questions.isEmpty, message.replyState?.allowsReply != false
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
            asyncReplies: asyncReplies,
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
        devicePlatform: Device.Platform,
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
        // Before the snapshot arrives, and for hosts that omit withheld reasons, the list still identifies a shell.
        let agentID = abpSession?.agent.id ?? summary?.agent.id ?? ""
        let terminal = SessionWorkspaceService.legacyTerminalAgent(agentID)
        let hasChat = !terminal && (hasPromptCap || !promptReasons.contains("not_supported_by_agent"))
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
            canResumeQueue: caps["session.queue@1"] != nil,
            canEditQueue: caps["session.queue_edit@1"] != nil,
            recallAll: caps["session.queue@1"]?["recall"]?.stringValue == "all",
            queueJoinsTurn: caps["session.queue@1"]?["joins"]?.stringValue == "tool_boundary",
            canSteer: caps["session.steering@1"] != nil,
            canRewind: caps["session.rewind@1"] != nil,
            canFork: caps["session.fork@1"] != nil,
            canForkEarlier: caps["session.fork@1"]?["at_turn"]?.boolValue == true,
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
        let branch = coveSession?.homeTopic == nil ? (coveSession?.worktree?.branch ?? workspace?.branch ?? "") : ""
        let repoName = workspace?.projectName ?? deviceName

        return SessionHeaderProjection(
            sessionID: sessionID,
            domainID: domainID,
            title: (abpSession?.title ?? summary?.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            agentID: agentID,
            agentName: abpSession?.agent.name ?? summary?.agent.name ?? abpSession?.agent.id ?? "",
            workspaceID: workspace?.id,
            repoName: repoName,
            branch: branch,
            worktreePath: coveSession?.worktree?.path,
            deviceID: coveSession?.device ?? abpSession?.host?.id ?? "",
            deviceName: deviceName,
            devicePlatform: devicePlatform,
            deviceOnline: deviceOnline,
            domainReachable: domainReachable,
            isArchived: isArchived,
            archivedAt: (coveSession?.archivedAt ?? abpSession?.archivedAt)?.rawValue,
            closedBy: operatorPeer(abpSession?.close ?? summary?.close, titles: titles),
            isResumable: !terminal && (abpSession.map { $0.resumable ?? ($0.native != nil) } ?? true),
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
            queuePause: queuePause(abpSession?.queuePaused, inputs: snapshot?.inputs ?? []),
            configOptions: configOptions,
            slashCommands: slashCommands,
            capabilities: capabilities,
            isCached: cached
        )
    }

    private static func queuePause(_ pause: QueuePaused?, inputs: [PendingInput]) -> SessionQueuePause? {
        guard let pause else { return nil }
        switch pause.reason {
        case .sendFailed:
            // A final steer failure has no pending input to retry. Only the queue can be resumed.
            return pause.inputID == nil ? .paused : .awaitsResend
        case .deliveryUnknown:
            // Steering is tracked on the original message. Resuming followers never resends that input.
            let steer = inputs.contains { $0.id == pause.inputID && $0.kind == .steer }
            return steer ? .paused : .awaitsResend
        default: return .paused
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
}

import Foundation

/// Why the transcript exists but the user cannot send another prompt.
public enum SessionPromptRestriction: Hashable, Sendable {
    case versionUnknown
    case untestedVersion
    case readOnly
}

/// Delivery pauses are resolved on the affected message. Other pauses resume from the first queue row.
public enum SessionQueuePause: Hashable, Sendable {
    case paused, awaitsResend
}

/// Capability-driven feature flags for a session (never branched on agent name, code rule C3).
public struct SessionCapabilitiesSummary: Hashable, Sendable {
    public let hasChat: Bool
    public let promptRestriction: SessionPromptRestriction?
    public let canResumeQueue: Bool
    public let canEditQueue: Bool
    public let recallAll: Bool
    public let queueJoinsTurn: Bool
    public let canSteer: Bool
    public let canRewind: Bool
    public let canFork: Bool
    public let canForkEarlier: Bool
    public let canInterrupt: Bool
    public let canSetMeta: Bool
    public let canUseCommands: Bool
    public let attachmentCapability: AttachmentCapability?

    public init(
        hasChat: Bool = true,
        promptRestriction: SessionPromptRestriction? = nil,
        canResumeQueue: Bool = false,
        canEditQueue: Bool = false,
        recallAll: Bool = false,
        queueJoinsTurn: Bool = false,
        canSteer: Bool = false,
        canRewind: Bool = false,
        canFork: Bool = false,
        canForkEarlier: Bool = false,
        canInterrupt: Bool = true,
        canSetMeta: Bool = true,
        canUseCommands: Bool = false,
        attachmentCapability: AttachmentCapability? = nil
    ) {
        self.hasChat = hasChat
        self.promptRestriction = promptRestriction
        self.canResumeQueue = canResumeQueue || canEditQueue
        self.canEditQueue = canEditQueue
        self.recallAll = recallAll
        self.queueJoinsTurn = queueJoinsTurn
        self.canSteer = canSteer
        self.canRewind = canRewind
        self.canFork = canFork
        self.canForkEarlier = canForkEarlier
        self.canInterrupt = canInterrupt
        self.canSetMeta = canSetMeta
        self.canUseCommands = canUseCommands
        self.attachmentCapability = attachmentCapability
    }
}

/// One choice inside a session setting (`model`, `effort`, `mode`, etc.).
public struct SessionConfigChoice: Identifiable, Hashable, Sendable {
    public var id: String { value }
    public let value: String
    public let label: String
    public let description: String?
    public let fullAccess: Bool

    public init(value: String, label: String, description: String? = nil, fullAccess: Bool = false) {
        self.value = value
        self.label = label
        self.description = description
        self.fullAccess = fullAccess
    }
}

/// Session setting projected from ABP `ConfigOption` (`session.config@1`).
public struct SessionConfigOption: Identifiable, Hashable, Sendable {
    public enum Category: Hashable, Sendable {
        case model
        case effort
        case mode
        case other
    }

    public let id: String
    public let category: Category
    public let label: String
    public let value: String?
    public let choices: [SessionConfigChoice]
    public let settable: Bool

    public init(
        id: String,
        category: Category,
        label: String,
        value: String?,
        choices: [SessionConfigChoice],
        settable: Bool
    ) {
        self.id = id
        self.category = category
        self.label = label
        self.value = value
        self.choices = choices
        self.settable = settable
    }

    public var currentChoice: SessionConfigChoice? {
        choices.first { $0.value == value }
    }

    public var currentLabel: String { currentChoice?.label ?? value ?? label }
}

/// Slash command offered by the agent (`session.commands@1`).
public struct SessionSlashCommand: Identifiable, Hashable, Sendable {
    public var id: String { name }
    public let name: String
    public let description: String?
    public let inputHint: String?
    public let interactive: Bool

    public init(name: String, description: String? = nil, inputHint: String? = nil, interactive: Bool = false) {
        self.interactive = interactive
        self.name = name
        self.description = description
        self.inputHint = inputHint
    }
}

/// The session a fork came from (components §6): its id, to open it, and the title to write.
public struct SessionForkOrigin: Hashable, Sendable {
    public let sessionID: String
    public let title: String

    public init(sessionID: String, title: String) {
        self.sessionID = sessionID
        self.title = title
    }
}

/// Projected session header and composer metadata, completely decoupled from `AgentBridgeKit` (C11).
public struct SessionHeaderProjection: Hashable, Sendable {
    /// Cached turns can be read before the subscription confirms the state of the session.
    public let isCached: Bool
    public let sessionID: String
    public let domainID: String
    public let title: String
    public let agentID: String
    public let agentName: String
    public let workspaceID: String?
    public internal(set) var repoName: String
    public internal(set) var branch: String
    public let worktreePath: String?
    public let deviceID: String
    public let deviceName: String
    public let devicePlatform: Device.Platform
    public let deviceOnline: Bool
    public let domainReachable: Bool
    public let isArchived: Bool
    public let archivedAt: String?
    public let closedBy: SessionPeer?
    public let isResumable: Bool
    public let branchGone: Bool
    public let isStarting: Bool
    public let startupBlocked: Bool
    public let dotState: SessionDotState
    /// A busy background alone does not queue a prompt or enable interrupt.
    public let isWorking: Bool
    public let activityDetail: String?
    public let workingSinceISO: String?
    public let errorName: String?
    public let errorMessage: String?
    public let goalText: String?
    public let queuePause: SessionQueuePause?
    public let configOptions: [SessionConfigOption]
    public let slashCommands: [SessionSlashCommand]
    public let capabilities: SessionCapabilitiesSummary

    public init(
        sessionID: String,
        domainID: String,
        title: String,
        agentID: String,
        agentName: String,
        workspaceID: String? = nil,
        repoName: String = "",
        branch: String = "",
        worktreePath: String? = nil,
        deviceID: String = "",
        deviceName: String = "",
        devicePlatform: Device.Platform = .linux,
        deviceOnline: Bool = true,
        domainReachable: Bool = true,
        isArchived: Bool = false,
        archivedAt: String? = nil,
        closedBy: SessionPeer? = nil,
        isResumable: Bool = true,
        branchGone: Bool = false,
        isStarting: Bool = false,
        startupBlocked: Bool = false,
        dotState: SessionDotState = .none,
        isWorking: Bool? = nil,
        activityDetail: String? = nil,
        workingSinceISO: String? = nil,
        errorName: String? = nil,
        errorMessage: String? = nil,
        goalText: String? = nil,
        queuePause: SessionQueuePause? = nil,
        configOptions: [SessionConfigOption] = [],
        slashCommands: [SessionSlashCommand] = [],
        capabilities: SessionCapabilitiesSummary = SessionCapabilitiesSummary(),
        isCached: Bool = false
    ) {
        self.sessionID = sessionID
        self.domainID = domainID
        self.title = title
        self.agentID = agentID
        self.agentName = AgentDisplay.name(for: agentID, reported: agentName)
        self.workspaceID = workspaceID
        self.repoName = repoName
        self.branch = branch
        self.worktreePath = worktreePath
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.devicePlatform = devicePlatform
        self.deviceOnline = deviceOnline
        self.domainReachable = domainReachable
        self.isArchived = isArchived
        self.archivedAt = archivedAt
        self.closedBy = closedBy
        self.isResumable = isResumable
        self.branchGone = branchGone
        self.isStarting = isStarting
        self.startupBlocked = startupBlocked
        self.dotState = dotState
        self.isWorking = isWorking ?? (dotState == .running)
        self.activityDetail = activityDetail
        self.workingSinceISO = workingSinceISO
        self.errorName = errorName
        self.errorMessage = errorMessage
        self.goalText = goalText
        self.queuePause = queuePause
        self.configOptions = configOptions
        self.slashCommands = slashCommands
        self.capabilities = capabilities
        self.isCached = isCached
    }

    /// Whether this kind of session takes a message at all, whatever the connection: not a closed one, a
    /// terminal-only one or one the agent keeps read-only.
    public var canComposePrompt: Bool {
        !isArchived && !startupBlocked && capabilities.hasChat && capabilities.promptRestriction == nil
    }

    /// Whether a message can go right now: one it takes, while the hub and its device are reachable.
    public var canSendPrompt: Bool {
        isInteractive && canComposePrompt
    }

    public var displayTitle: String {
        title.isEmpty ? agentName : title
    }

    public var spokenTitle: String {
        title.isEmpty || title == agentName || agentName.isEmpty ? displayTitle : "\(agentName) · \(title)"
    }

    public var isInteractive: Bool {
        !isCached && !isArchived && domainReachable && deviceOnline
    }
}

extension SessionDetailModel {
    /// A topic rename is a change to the topic list, independent of the conversation snapshot.
    public internal(set) var header: SessionHeaderProjection {
        get {
            if projectedHeader.agentID.isEmpty, let launchHeader { return launchHeader }
            guard let session = domainModel.sessions[sessionID], let name = domainModel.homeName(for: session) else {
                return projectedHeader
            }
            var result = projectedHeader
            result.repoName = name
            result.branch = ""
            return result
        }
        set { projectedHeader = newValue }
    }

    public var displayDotState: SessionDotState { visibleComposerBlock == nil ? header.dotState : .offline }
    public var devicePlatform: Device.Platform {
        let id = fileDeviceID
        return domainModel.devices[id]?.platform ?? header.devicePlatform
    }
}

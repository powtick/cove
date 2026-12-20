import Foundation

/// Option inside a Permission or Plan Approval card (`components.md` §8, §9).
public struct CardOption: Identifiable, Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case allowOnce
        case allowAlways
        case deny
        case other
    }

    public let id: String
    public let label: String
    public let kind: Kind
    public let description: String?
    public let persists: Bool
    public let requiresText: Bool
    public let nextMode: String?

    public init(
        id: String,
        label: String,
        kind: Kind = .other,
        description: String? = nil,
        persists: Bool = false,
        requiresText: Bool = false,
        nextMode: String? = nil
    ) {
        self.id = id
        self.label = label
        self.kind = kind
        self.description = description
        self.persists = persists
        self.requiresText = requiresText
        self.nextMode = nextMode
    }
}

/// Option inside one question of a Question interaction card.
public struct CardQuestionOption: Identifiable, Hashable, Sendable {
    public let id: String
    public let label: String
    public let description: String?
    public let recommended: Bool

    public init(id: String, label: String, description: String? = nil, recommended: Bool = false) {
        self.id = id
        self.label = label
        self.description = description
        self.recommended = recommended
    }
}

/// One question step inside a Question interaction card.
public struct CardQuestion: Identifiable, Hashable, Sendable {
    public enum Mode: String, Hashable, Sendable {
        case single
        case multi
        case text
    }

    public let id: String
    public let header: String?
    public let text: String
    public let mode: Mode
    public let options: [CardQuestionOption]
    public let allowOther: Bool
    public let required: Bool
    public let secret: Bool
    public let placeholder: String?

    public init(
        id: String,
        header: String? = nil,
        text: String,
        mode: Mode,
        options: [CardQuestionOption] = [],
        allowOther: Bool = false,
        required: Bool = true,
        secret: Bool = false,
        placeholder: String? = nil
    ) {
        self.id = id
        self.header = header
        self.text = text
        self.mode = mode
        self.options = options
        self.allowOther = allowOther
        self.required = required
        self.secret = secret
        self.placeholder = placeholder
    }
}

/// Pending interaction waiting for the user above the session composer (`components.md` §8, §9).
public struct PendingInteractionCard: Identifiable, Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case permission
        case dialog
        case question
        case planApproval
        case form
    }

    public let id: String
    public let occurrence: String
    public let kind: Kind
    public let answerableByClient: Bool
    public let isResolving: Bool
    public let title: String
    public let prompt: String
    public let command: String?
    public let cwd: String?
    public let options: [CardOption]
    public let questions: [CardQuestion]
    public let fields: [FormFieldDescriptor]
    public let planMarkdown: String?
    /// A question of several can be left unanswered (ABP `skip_questions`); otherwise each needs an answer, or × for none.
    public let skipsQuestions: Bool
    /// Preserve the actual prompt even when the only route for answering is the terminal.
    public var terminalPrompt: String? {
        guard !answerableByClient else { return nil }
        var lines: [String] = []
        for value in [title, prompt, command ?? ""] + questions.map(\.text)
        where !value.isEmpty && !lines.contains(value) {
            lines.append(value)
        }
        return lines.joined(separator: "\n")
    }

    public var initialChoice: CardOption? {
        guard answerableByClient, !isResolving else { return nil }
        switch kind {
        case .permission: return options.first(where: { $0.kind == .allowOnce }) ?? options.first
        case .dialog: return options.first
        default: return nil
        }
    }

    public func choice(forDigit key: String) -> CardOption? {
        guard kind == .dialog || kind == .permission, answerableByClient, !isResolving, key.count == 1,
            let digit = Int(key), options.indices.contains(digit - 1)
        else { return nil }
        return options[digit - 1]
    }

    public var dialogHeading: String {
        title.isEmpty ? String(prompt.prefix { !$0.isNewline }) : title
    }

    public var dialogBody: String {
        guard title.isEmpty || prompt == title else { return prompt }
        return String(prompt.dropFirst(dialogHeading.count).drop(while: \.isNewline))
    }

    public init(
        id: String,
        occurrence: String,
        kind: Kind,
        answerableByClient: Bool,
        isResolving: Bool = false,
        title: String,
        prompt: String,
        command: String? = nil,
        cwd: String? = nil,
        options: [CardOption] = [],
        questions: [CardQuestion] = [],
        fields: [FormFieldDescriptor] = [],
        planMarkdown: String? = nil,
        skipsQuestions: Bool = false
    ) {
        self.id = id
        self.occurrence = occurrence
        self.kind = kind
        self.answerableByClient = answerableByClient
        self.isResolving = isResolving
        self.title = title
        self.prompt = prompt
        self.command = command
        self.cwd = cwd
        self.options = options
        self.questions = questions
        self.fields = fields
        self.planMarkdown = planMarkdown
        self.skipsQuestions = skipsQuestions
    }
}

/// Structured user answer for one question inside a Question card.
public struct QuestionAnswerDraft: Hashable, Sendable {
    public let questionID: String
    public let optionIDs: [String]
    public let text: String?

    public init(questionID: String, optionIDs: [String] = [], text: String? = nil) {
        self.questionID = questionID
        self.optionIDs = optionIDs
        self.text = text
    }
}

/// Inline preview state for Rewind or Fork confirmation (`flows.md` §7).
public enum HistoryActionPreview: Hashable, Sendable {
    case rewind(
        turnID: String,
        token: String,
        affectedTurnIDs: [String],
        canRestoreFiles: Bool,
        returnsText: String?
    )
    case fork(turnID: String, token: String, keptTurnCount: Int)

    public func dimmedTurnIDs(in turns: [TimelineTurn]) -> Set<String> {
        switch self {
        case .rewind(_, _, let affected, _, _):
            return Set(affected)
        case .fork(let turnID, _, _):
            return Set(turns.drop(while: { $0.id != turnID }).dropFirst().map(\.id))
        }
    }

    public var anchorTurnID: String {
        switch self {
        case .rewind(let turnID, _, _, _, _), .fork(let turnID, _, _):
            return turnID
        }
    }
}

/// Resume readiness reported by `_cove/session/resume_preview`.
public struct SessionResumePreview: Hashable, Sendable {
    public enum Needs: String, Hashable, Sendable {
        case ready
        case checkout
        case location
    }

    public let needs: Needs
    public let branch: String?
    public let deviceOnline: Bool
    public let serviceRemoved: Bool

    public init(needs: Needs, branch: String?, deviceOnline: Bool, serviceRemoved: Bool) {
        self.needs = needs
        self.branch = branch
        self.deviceOnline = deviceOnline
        self.serviceRemoved = serviceRemoved
    }
}

/// Choice for where to resume a session whose branch was deleted (`_cove/session/resume`).
public enum ResumeLocationChoice: String, Hashable, Sendable {
    case main
    case newBranch
}

/// One attachment currently staged in a session or new-session composer.
public struct DraftAttachmentItem: Identifiable, Hashable, Sendable {
    public enum UploadState: Hashable, Sendable {
        case uploading(progress: Double)
        case uploaded(ref: String, partKind: AttachmentPartKind)
        case failed(message: String)
        case tooLarge(maxBytes: Int64)
    }

    public let id: String
    public let name: String
    public let mime: String
    public let sizeBytes: Int64
    public private(set) var isImage: Bool
    public var sendAsFile: Bool
    public let data: Data
    public var uploadSession: UploadSession?
    /// A resumable handle belongs to the hub that issued it.
    var uploadDomainID: String?
    public var state: UploadState

    public init(
        id: String,
        name: String,
        mime: String,
        sizeBytes: Int64,
        isImage: Bool,
        sendAsFile: Bool = false,
        data: Data,
        uploadSession: UploadSession? = nil,
        state: UploadState
    ) {
        self.id = id
        self.name = name
        self.mime = mime
        self.sizeBytes = sizeBytes
        self.isImage = isImage
        self.sendAsFile = sendAsFile
        self.data = data
        self.uploadSession = uploadSession
        self.state = state
    }

    /// Project the chip and the wire part together. The original draft keeps the user's choice
    /// and the uploaded reference when switching back to a model that accepts images.
    public func forModel(imageInput: Bool) -> Self {
        guard isImage, !imageInput else { return self }
        var file = self
        file.isImage = false
        file.sendAsFile = true
        if case .uploaded(let ref, _) = state { file.state = .uploaded(ref: ref, partKind: .attachment) }
        return file
    }

    public var isReadyToSend: Bool {
        if case .uploaded = state { return true }
        return false
    }

    public var isUploading: Bool {
        if case .uploading = state { return true }
        return false
    }
}

/// Workspace file match returned by `_cove/fs/search` for `@` mentions.
public struct WorkspaceFileMatch: Identifiable, Hashable, Sendable {
    public var id: String { path }
    public let path: String
    public let isDirectory: Bool

    public init(path: String, isDirectory: Bool) {
        self.path = path
        self.isDirectory = isDirectory
    }
}

/// Directory entry returned by `_cove/fs/browse` for the new-session Import Project browser.
public struct DirectoryEntryItem: Identifiable, Hashable, Sendable {
    public var id: String { path }
    public let name: String
    public let path: String
    public let isGitRepo: Bool
    public var imported: Bool { workspaceID != nil }
    /// Tapping a folder opens it, while tapping a repository would import it.
    public var isSelectable: Bool { !isGitRepo || !imported }
    public let workspaceID: String?

    public init(name: String, path: String, isGitRepo: Bool, workspaceID: String? = nil) {
        self.name = name
        self.path = path
        self.isGitRepo = isGitRepo
        self.workspaceID = workspaceID
    }
}

/// Target option for launching a new session on a device (`components.md` §11).
public struct NewSessionDeviceOption: Identifiable, Hashable, Sendable {
    public var id: String { "\(domainID)::\(deviceID)" }
    public let domainID: String
    public let deviceID: String
    public let deviceName: String
    public let platform: Device.Platform
    public let online: Bool
    public let agents: [NewSessionAgentOption]

    private static let pickerRank = Dictionary(uniqueKeysWithValues: zip(AgentCatalog.pickerOrder, 0...))

    public init(
        domainID: String,
        deviceID: String,
        deviceName: String,
        platform: Device.Platform = .macos,
        online: Bool,
        agents: [NewSessionAgentOption]
    ) {
        self.domainID = domainID
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.platform = platform
        self.online = online
        self.agents = agents.sorted {
            Self.pickerRank[$0.id, default: .max] < Self.pickerRank[$1.id, default: .max]
        }
    }
}

/// Agent choice on a target device for the new-session composer.
public struct NewSessionAgentOption: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let isTerminalOnly: Bool
    public let installed: Bool
    public let unavailableReasons: [String]
    public let launchConfig: [SessionConfigOption]

    public init(
        id: String,
        name: String,
        isTerminalOnly: Bool = false,
        installed: Bool = true,
        unavailableReasons: [String] = [],
        launchConfig: [SessionConfigOption] = []
    ) {
        self.id = id
        self.name = AgentDisplay.name(for: id, reported: name)
        self.isTerminalOnly = isTerminalOnly
        self.installed = installed
        self.unavailableReasons = unavailableReasons
        self.launchConfig = launchConfig
    }
}

/// Write operation whose outcome became unknown after the hub dispatched it to a node (`api.md` §1.4).
public enum UnknownRequestOperation: String, Hashable, Sendable {
    case createSession
    case resumeSession
    case backupRun
}

/// High-level action error category decoupled from `AgentBridgeKit` for SwiftUI localization (C11).
public enum CoveActionErrorKind: Hashable, Sendable {
    case notConnected
    case hostUnreachable
    case disconnected
    case timedOut
    case configurationBusy
    case cardUnconfirmed
    case cardSubmitting
    case launchFailed
    case agentUnavailable
    case branchExists
    case gitFailed
    case worktreeCreatedSessionFailed
    case invalidRequest
    case unreadableResponse
    case requestFailed
    case pathDenied
    case notFound
    case conflict
    case nameTaken
    case backupInProgress
    case dirUnwritable
    case invalidSettings
    case isCurrentClient
    case forbidden
    case message(String)
}

/// Actionable connection or version notice for one domain (`design/modules.md` §5).
///
/// Revoked pairings are not a notice: the domain is removed from this device.
public enum DomainNoticeKind: Hashable, Sendable {
    case unreachable
    case clientOutdated(minVersion: String)
    case hubOutdated
    /// The saved credential cannot be read on this device; pairing again replaces it.
    case credentialUnreadable

    /// Whether the home list says it in words. A domain that is out of reach or needs an update is said only on
    /// the devices page and in a session's bottom area; home shows hollow dots (modules §5). An unreadable
    /// credential has no other place offering “Pair Again”.
    public var isSaidOnHome: Bool { self == .credentialUnreadable }
}

/// Resolution status returned by `_cove/request/get` for a `result_unknown` request.
public enum UnknownRequestState: Hashable, Sendable {
    case unknown
    case pending
    case done(sessionID: String?)
    case failed(message: String)
}

/// Observable banner state for a `result_unknown { request_id }` response (never auto-replayed).
public struct UnknownRequestNotice: Identifiable, Hashable, Sendable {
    public var id: String { requestID }
    public let domainID: String
    public let requestID: String
    public let operation: UnknownRequestOperation
    public var state: UnknownRequestState
    public var isChecking: Bool

    struct SubmittedDraft: Hashable, Sendable {
        let agent: String
        let text: String
        let attachmentIDs: [String]
    }
    var submittedDraft: SubmittedDraft?

    public init(
        domainID: String,
        requestID: String,
        operation: UnknownRequestOperation,
        state: UnknownRequestState = .unknown,
        isChecking: Bool = false
    ) {
        self.domainID = domainID
        self.requestID = requestID
        self.operation = operation
        self.state = state
        self.isChecking = isChecking
    }
}

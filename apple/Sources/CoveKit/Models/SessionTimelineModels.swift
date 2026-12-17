import Foundation

/// Origin of a user message or incoming letter in the conversation timeline.
public enum TimelineMessageOrigin: Hashable, Sendable {
    case you(deviceName: String?)
    case task(taskID: String, taskName: String?)
    case agent(sessionID: String?, label: String?)
    case terminal
    case system
}

/// Attachment shown inside a delivered user message bubble.
extension TimelineAttachment {
    /// A message's files after its body (design/files.md §8): not its pictures, and each attachment once (the same
    /// `ref` sent twice is one file; same-named files with their own refs stay apart), in the order sent.
    public static func files(_ attachments: [TimelineAttachment]) -> [TimelineAttachment] {
        var seen = Set<String>()
        return attachments.filter { attachment in
            guard !attachment.isImage else { return false }
            guard let ref = attachment.ref else { return true }
            return seen.insert(ref).inserted
        }
    }
}

public struct TimelineAttachment: Identifiable, Hashable, Sendable {
    public let id: String
    public let ref: String?
    public let name: String
    public let mime: String?
    public let isImage: Bool
    public let sizeBytes: Int64?

    public init(
        id: String,
        ref: String?,
        name: String,
        mime: String?,
        isImage: Bool,
        sizeBytes: Int64?
    ) {
        self.id = id
        self.ref = ref
        self.name = name
        self.mime = mime
        self.isImage = isImage
        self.sizeBytes = sizeBytes
    }
}

/// One parsed line of a unified diff block.
public struct TimelineDiffLine: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable {
        case hunk
        case marker
        case context
        case added
        case removed
    }

    public let id: Int
    public let kind: Kind
    public let lineNumber: String
    public let sign: String
    public let text: String

    public init(id: Int, kind: Kind, lineNumber: String, sign: String, text: String) {
        self.id = id
        self.kind = kind
        self.lineNumber = lineNumber
        self.sign = sign
        self.text = text
    }
}

/// One file, including all of its fragments in this tool call.
public struct TimelineDiff: Identifiable, Hashable, Sendable {
    public let id: String
    public let path: String
    public let oldPath: String?
    public let changeKind: String
    public let addedCount: Int
    public let removedCount: Int
    public let lines: [TimelineDiffLine]
    public let isTruncated: Bool
    public var canFetch: Bool { !pending.isEmpty }
    let pending: [ToolEdit]
}

/// One todo checklist row rendered inside a tool call or session state.
public struct TimelineTodoEntry: Identifiable, Hashable, Sendable {
    public enum Status: String, Hashable, Sendable {
        case pending
        case inProgress
        case completed
        case failed
        case skipped
        case cancelled

        public var isActive: Bool { self == .pending || self == .inProgress }
    }

    public let id: String
    public let text: String
    public let status: Status
    public let activeText: String?

    public var completed: Bool { status == .completed }
    public var inProgress: Bool { status == .inProgress }

    public init(id: String, text: String, status: Status, activeText: String? = nil) {
        self.id = id
        self.text = text
        self.status = status
        self.activeText = activeText
    }

    public init(id: String, text: String, completed: Bool, inProgress: Bool = false) {
        self.id = id
        self.text = text
        self.status = completed ? .completed : (inProgress ? .inProgress : .pending)
        self.activeText = nil
    }
}

/// Latest active step checklist docked above the composer, independent of timeline pagination and plan approval.
public struct StepChecklistProjection: Hashable, Sendable {
    public let itemID: String
    public let turnID: String?
    public let entries: [TimelineTodoEntry]
    public let completedCount: Int
    public let currentIndex: Int

    public var totalCount: Int { entries.count }
    public var currentTitle: String {
        entries.indices.contains(currentIndex) ? entries[currentIndex].text : ""
    }

    public init(
        itemID: String,
        turnID: String?,
        entries: [TimelineTodoEntry],
        completedCount: Int,
        currentIndex: Int
    ) {
        self.itemID = itemID
        self.turnID = turnID
        self.entries = entries
        self.completedCount = completedCount
        self.currentIndex = currentIndex
    }
}

/// Search match row inside a tool call's `matches` result block.
public struct TimelineMatchEntry: Identifiable, Hashable, Sendable {
    public let id: String
    public let path: String?
    public let line: Int?
    public let title: String?
    public let preview: String?

    public init(id: String, path: String?, line: Int?, title: String?, preview: String?) {
        self.id = id
        self.path = path
        self.line = line
        self.title = title
        self.preview = preview
    }
}

/// Normalized detail block inside an expanded tool call row (`components.md` §6).
public enum TimelineToolPart: Identifiable, Hashable, Sendable {
    case command(
        id: String,
        command: String,
        exitCode: Int?,
        durationMs: Int?,
        lines: [String],
        totalBytes: Int?,
        isTruncated: Bool,
        contentField: String
    )
    case diff(TimelineDiff)
    case matches(id: String, items: [TimelineMatchEntry])
    case todo(id: String, entries: [TimelineTodoEntry])
    case text(id: String, lines: [String], totalBytes: Int?, isTruncated: Bool, contentField: String)
    case sessionLink(id: String, sessionID: String, title: String?)
    case error(id: String, message: String)

    public var id: String {
        switch self {
        case .command(let id, _, _, _, _, _, _, _),
            .matches(let id, _),
            .todo(let id, _),
            .text(let id, _, _, _, _),
            .sessionLink(let id, _, _),
            .error(let id, _):
            return id
        case .diff(let diff):
            return diff.id
        }
    }
}

extension TimelineToolPart {
    /// An empty field means only the preview exists (the agent itself cut the output).
    public var truncatedOutputField: String? {
        switch self {
        case .command(_, _, _, _, _, _, true, let field), .text(_, _, _, true, let field): field
        default: nil
        }
    }

    public func withOutput(_ content: LoadedItemContent) -> Self {
        let lines = content.text.components(separatedBy: "\n")
        switch self {
        case .command(let id, let command, let exitCode, let durationMs, _, _, _, _):
            return .command(
                id: id, command: command, exitCode: exitCode, durationMs: durationMs, lines: lines,
                totalBytes: content.totalBytes, isTruncated: content.isTruncated, contentField: "")
        case .text:
            return .text(
                id: id, lines: lines, totalBytes: content.totalBytes, isTruncated: content.isTruncated, contentField: ""
            )
        default: return self
        }
    }
}

/// A file a tool call touches (`locations`), at a line when it names one: the tool row links it to the file page.
public struct TimelineFileLocation: Hashable, Sendable {
    public let path: String
    public let line: Int?

    public init(path: String, line: Int?) {
        self.path = path
        self.line = line
    }
}

/// One tool execution item inside a conversation turn.
public struct TimelineToolCall: Identifiable, Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable {
        case read
        case edit
        case write
        case execute
        case search
        case webSearch
        case think
        case fetch
        case mcp
        case task
        case todo
        case other
    }

    public enum Status: String, Hashable, Sendable {
        case pending
        case running
        case completed
        case failed
        case cancelled
    }

    public let id: String
    public let callID: String
    public let waitingForAnswer: Bool
    public internal(set) var backgroundID: String?
    /// Only still-actionable calls (background cards and pending approvals) stay visible outside a folded turn.
    public var staysVisible: Bool { backgroundID != nil || status == .pending || waitingForAnswer }
    public let kind: Kind
    public let title: String
    public let status: Status
    public let startedAtISO: String?
    public let durationMs: Int?
    public let addedCount: Int
    public let removedCount: Int
    public let parts: [TimelineToolPart]
    /// The file a read or write works on (its first location), for the link in the expanded row.
    public let location: TimelineFileLocation?

    public init(
        id: String,
        callID: String,
        kind: Kind,
        title: String,
        status: Status,
        startedAtISO: String? = nil,
        durationMs: Int? = nil,
        addedCount: Int = 0,
        removedCount: Int = 0,
        parts: [TimelineToolPart] = [], waitingForAnswer: Bool = false, location: TimelineFileLocation? = nil
    ) {
        self.location = location
        self.id = id
        self.callID = callID
        self.waitingForAnswer = waitingForAnswer
        self.kind = kind
        self.title = title
        self.status = status
        self.startedAtISO = startedAtISO
        self.durationMs = durationMs
        self.addedCount = addedCount
        self.removedCount = removedCount
        self.parts = parts
    }
}

/// Resolved interaction receipt written inline in the conversation (`components.md` §6“Receipts”): what was decided
/// and by whom; the App writes the words.
public struct TimelineReceipt: Identifiable, Hashable, Sendable {
    static func identifier(request: String, occurrence: String) -> String {
        "receipt-\(request)-\(occurrence)"
    }

    public enum Decision: Hashable, Sendable {
        case allowedOnce
        /// Options chosen, by their labels (a permission scope, a plan option, a question's answers).
        case chose([String])
        /// A question answered in words.
        case answered(String)
        case denied(reason: String?)
        case filled(formTitle: String)
        /// The question was put away with ×.
        case notAnswered
        /// Nobody chose: the session closed or the agent took the request back.
        case cancelled
        case cancelledBecause(InteractionCancelReason)
    }

    /// Where the decision came from (the end that made it, never the device being looked at).
    public enum Source: Hashable, Sendable {
        /// A device's name, or the title of the session whose agent answered.
        case named(String)
        case peer(SessionPeer)
        case terminal
        case timeout
    }

    public let id: String
    public let interactionID: String
    public let decision: Decision
    public let source: Source?
    public let timestampISO: String

    public init(id: String, interactionID: String, decision: Decision, source: Source?, timestampISO: String) {
        self.id = id
        self.interactionID = interactionID
        self.decision = decision
        self.source = source
        self.timestampISO = timestampISO
    }
}

/// One rendered item inside a ``TimelineTurn``.
public enum TimelineItem: Identifiable, Hashable, Sendable {
    case userMessage(
        id: String,
        text: String,
        origin: TimelineMessageOrigin,
        attachments: [TimelineAttachment],
        timestampISO: String
    )
    case commentary(id: String, text: String, isStreaming: Bool)
    case agentMessage(id: String, text: String, isStreaming: Bool)
    case asyncMessage(TimelineAsyncMessage, isStreaming: Bool)
    case reasoning(
        id: String, text: String, isSummary: Bool, durationMs: Int?, isStreaming: Bool, startedAtISO: String?)
    case created(SessionCreation)
    case toolCall(TimelineToolCall)
    case planDocument(id: String, title: String, markdown: String, revised: Bool)
    case slashBanner(id: String, kind: String, text: String, timestampISO: String)
    case error(id: String, name: String, message: String)
    case receipt(TimelineReceipt)

    public var id: String {
        switch self {
        case .userMessage(let id, _, _, _, _),
            .agentMessage(let id, _, _),
            .commentary(let id, _, _),
            .reasoning(let id, _, _, _, _, _),
            .planDocument(let id, _, _, _),
            .slashBanner(let id, _, _, _),
            .error(let id, _, _):
            return id
        case .created(let creation): return "created-\(creation.peer.id)"
        case .asyncMessage(let message, _): return message.id
        case .toolCall(let call):
            return call.id
        case .receipt(let receipt):
            return receipt.id
        }
    }
}

/// One conversation turn containing user prompt, tool calls, replies, and receipts.
public struct TimelineTurn: Identifiable, Hashable, Sendable {
    public enum Status: String, Hashable, Sendable {
        case running
        case completed
        case interrupted
        case failed
        case unknown
    }

    public let id: String
    public let inputID: String?
    public let position: Int?
    public var scrollID: String { inputID.map(SendingMessageProjection.scrollID(for:)) ?? "turn-\(id)" }
    public let status: Status
    public let startedAtISO: String
    public let endedAtISO: String?
    public let durationSeconds: Double?
    public let items: [TimelineItem]
    public let hasUserMessage: Bool
    public let interruptionRequested: Bool
    public let interruptedBy: SessionPeer?
    public let activity: TurnActivity?
    public let hasOpenInteraction: Bool
    /// Terminal failed turn without an inline `.error` item or matching tail error card; shown outside the fold.
    public let turnFailure: TimelineTurnFailure?
    public var interruptionUnconfirmed: Bool { status == .unknown && interruptionRequested }

    /// True only when the turn reached a real terminal state with no open interactions.
    public var isTerminal: Bool {
        guard !hasOpenInteraction else { return false }
        switch status {
        case .completed, .interrupted, .failed: return true
        case .unknown: return endedAtISO != nil
        case .running: return false
        }
    }

    /// True when the chronological stream already displays an active running tool call, thinking line, or live text.
    public var hasInlineRunningWork: Bool {
        items.contains { item in
            switch item {
            case .toolCall(let call):
                return call.status == .running && !call.waitingForAnswer
            case .commentary(_, _, let streaming), .agentMessage(_, _, let streaming):
                return streaming
            case .reasoning(_, _, _, let durationMs, let streaming, _):
                return streaming || (!isTerminal && durationMs == nil)
            default:
                return false
            }
        }
    }

    public init(
        id: String,
        inputID: String? = nil,
        position: Int? = nil,
        status: Status,
        startedAtISO: String,
        endedAtISO: String? = nil,
        durationSeconds: Double? = nil,
        items: [TimelineItem],
        hasUserMessage: Bool = false,
        interruptionRequested: Bool = false,
        interruptedBy: SessionPeer? = nil,
        activity: TurnActivity? = nil,
        hasOpenInteraction: Bool = false,
        turnFailure: TimelineTurnFailure? = nil
    ) {
        self.id = id
        self.inputID = inputID
        self.position = position
        self.status = status
        self.startedAtISO = startedAtISO
        self.endedAtISO = endedAtISO
        self.durationSeconds = durationSeconds
        self.items = items
        self.hasUserMessage = hasUserMessage
        self.interruptionRequested = interruptionRequested
        self.interruptedBy = interruptedBy
        self.activity = activity
        self.hasOpenInteraction = hasOpenInteraction
        self.turnFailure = turnFailure
    }

    /// The turn still being written: stays live until it reaches a real terminal state with no open interactions,
    /// even while waiting on a card or reconnecting. A terminal turn stays folded while the next message is on its way.
    public static func liveID(in turns: [TimelineTurn], isWorking: Bool) -> String? {
        guard let last = turns.last, !last.isTerminal else { return nil }
        return last.id
    }

    /// Whether this turn already renders an inline timeline error item matching the given session error.
    func showsError(name: String, message: String) -> Bool {
        items.contains { item in
            guard case .error(_, let itemName, let itemMessage) = item else { return false }
            return message.isEmpty ? (itemMessage.isEmpty && itemName == name) : itemMessage == message
        }
    }
}

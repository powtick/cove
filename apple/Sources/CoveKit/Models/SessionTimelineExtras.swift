import AgentBridgeKit
import Foundation

/// Terminal failure summary on a turn without an inline `.error` item or matching tail error card.
public struct TimelineTurnFailure: Hashable, Sendable {
    public let name: String
    public let message: String

    public init(name: String, message: String) {
        self.name = name
        self.message = message
    }
}

/// One structured question carried on a non-blocking async agent message (`delivery == "async"`).
public struct TimelineAsyncQuestion: Hashable, Sendable {
    public let title: String
    public let options: [String]

    public init(title: String, options: [String] = []) {
        self.title = title
        self.options = options
    }
}

/// Delivery state of a user reply/answer to an async message across all clients.
public enum TimelineAsyncReplyState: String, Hashable, Sendable {
    case queued
    case sending
    case answered
    case unconfirmed
    case failed
    case retryInQueue

    public var allowsReply: Bool { self == .failed }
}

/// Non-blocking async agent message (`delivery == "async"`), with optional structured questions.
public struct TimelineAsyncMessage: Identifiable, Hashable, Sendable {
    public var id: String { itemID }
    public let itemID: String
    public let text: String
    public let questions: [TimelineAsyncQuestion]
    public let replyState: TimelineAsyncReplyState?

    public init(
        itemID: String,
        text: String,
        questions: [TimelineAsyncQuestion] = [],
        replyState: TimelineAsyncReplyState? = nil
    ) {
        self.itemID = itemID
        self.text = text
        self.questions = questions
        self.replyState = replyState
    }
}

/// Draft answer for one question inside an async question card (never touches the main composer draft).
public struct AsyncAnswerDraft: Hashable, Sendable {
    public var selected: Int?
    public var text: String

    public init(selected: Int? = nil, text: String = "") {
        self.selected = selected
        self.text = text
    }
}

/// Draft state for a non-blocking async question card, preserved across Later / blocking cards.
public struct AsyncQuestionDraft: Hashable, Sendable {
    public var index: Int
    public var folded: Bool
    public var answers: [AsyncAnswerDraft]

    public init(index: Int = 0, folded: Bool = false, answers: [AsyncAnswerDraft] = []) {
        self.index = index
        self.folded = folded
        self.answers = answers
    }
}

/// User message currently being delivered to the agent (or waiting on initial session startup),
/// rendered directly in the conversation timeline rather than stacked in the composer queue strip.
public struct SendingMessageProjection: Identifiable, Hashable, Sendable {
    public static func scrollID(for id: String) -> String { "input-\(id)" }
    public var scrollID: String { Self.scrollID(for: id) }
    public let id: String
    public let text: String
    public let attachments: [TimelineAttachment]
    public let timestampISO: String
    /// A retry is valid only for this version of the input holding up the queue.
    public let retryRevision: Int?
    public let failure: SessionFailure?

    public init(
        id: String,
        text: String,
        attachments: [TimelineAttachment] = [],
        timestampISO: String = "",
        retryRevision: Int? = nil,
        failure: SessionFailure? = nil
    ) {
        self.id = id
        self.text = text
        self.attachments = attachments
        self.timestampISO = timestampISO
        self.retryRevision = retryRevision
        self.failure = failure
    }

    public func withFailure(_ failure: SessionFailure?) -> SendingMessageProjection {
        SendingMessageProjection(
            id: id, text: text, attachments: attachments, timestampISO: timestampISO, retryRevision: retryRevision,
            failure: failure)
    }
}

/// Pending queued message rendered above the composer (`components.md` §7).
public struct QueuedInputProjection: Identifiable, Hashable, Sendable {
    public let id: String
    public let text: String
    public let attachmentCount: Int
    public let canSteer: Bool
    public let editable: Bool
    let input: PendingInput?

    public init(
        id: String,
        text: String,
        attachmentCount: Int = 0,
        canSteer: Bool = false,
        editable: Bool = true,
        input: PendingInput? = nil
    ) {
        self.id = id
        self.text = text
        self.attachmentCount = attachmentCount
        self.canSteer = canSteer
        self.editable = editable
        self.input = input
    }
}

enum TimelineCommand: String {
    case compact, clear, goal
}

extension TimelineItem {
    var command: TimelineCommand? {
        guard case .slashBanner(_, let kind, _, _) = self else { return nil }
        return TimelineCommand(rawValue: kind)
    }
}

extension TimelineTurn {
    public var isCommand: Bool { items.first?.command != nil }

    /// “Copy reply” uses the same Markdown as desktop (components §6 “Reply body”).
    /// Replies, async messages and plans appear in order, a blank line apart.
    public var replyMarkdown: String {
        items.compactMap { item -> String? in
            switch item {
            case .agentMessage(_, let text, _): text
            case .asyncMessage(let message, _): message.text
            case .planDocument(_, _, let markdown, _): markdown
            default: nil
            }
        }
        .filter { !$0.isEmpty }
        .joined(separator: "\n\n")
    }
}

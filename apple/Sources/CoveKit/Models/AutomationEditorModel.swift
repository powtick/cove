import Foundation
import Observation

/// The dialog that makes or changes an automation (`design/modules.md` §2). Where it works, with which agent and what
/// it says is the new-session page's own box, on a model of its own: saved with the automation instead of sent.
@MainActor
@Observable
public final class AutomationEditorModel: Identifiable {
    /// What a new one starts from, picked among the examples.
    public struct Example: Hashable, Identifiable, Sendable {
        public let name: String
        public let rule: Rule
        public let prompt: String
        public var id: String { name }

        public init(name: String, rule: Rule, prompt: String) {
            self.name = name
            self.rule = rule
            self.prompt = prompt
        }
    }

    public let domainID: String
    /// The one being changed, as it was read: a run that starts meanwhile doesn't touch what is being written.
    public let original: CoveTask?
    public var name: String
    public var rule: Rule { didSet { failure = nil } }
    public var zone: String { didSet { failure = nil } }
    /// 1: the next run queues. Above it, that many go on at once and the rest queue.
    public var parallel: Int
    /// The session it writes to; nil: a new one each time.
    public var sessionID: String?
    /// A worktree of its own for each run.
    public var ownWorktree: Bool
    public let box: NewSessionModel
    public private(set) var times: [Date] = []
    /// The rule means nothing, or its time is over.
    public private(set) var neverRuns = false
    public private(set) var saving = false
    public var failure: SessionFailure?

    @ObservationIgnored private weak var coordinator: AppCoordinator?
    @ObservationIgnored private let opened: Written

    /// What tells whether something was changed.
    private struct Written: Equatable {
        let name: String
        let rule: Rule
        let zone: String
        let parallel: Int
        let sessionID: String?
        let ownWorktree: Bool
        let box: NewSessionModel.Written
    }

    public init(coordinator: AppCoordinator, domainID: String, original: CoveTask? = nil, example: Example? = nil) {
        let box = NewSessionModel(store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { _ in 0 })
        var (session, own): (String?, Bool) = (nil, false)
        switch original?.action {
        case .create(let action):
            own = action.newWorktree
            box.start(in: domainID, prompt: action.prompt, files: action.files, launch: action)
        case .send(let action):
            session = action.session
            box.start(in: domainID, prompt: action.prompt, files: action.files)
        case .unknown, nil:
            box.start(in: domainID, prompt: example?.prompt ?? "", files: [])
        }
        let opened = Written(
            name: original?.name ?? example?.name ?? "",
            rule: original?.schedule?.rule ?? example?.rule ?? .weekdays(time: "09:00"),
            zone: original?.schedule?.timezone ?? TimeZone.current.identifier, parallel: original?.maxRunning ?? 1,
            sessionID: session, ownWorktree: own, box: box.written)
        self.coordinator = coordinator
        self.domainID = domainID
        self.original = original
        self.box = box
        self.opened = opened
        name = opened.name
        rule = opened.rule
        zone = opened.zone
        parallel = opened.parallel
        sessionID = opened.sessionID
        ownWorktree = opened.ownWorktree
    }

    public var hasChanges: Bool {
        opened
            != Written(
                name: name, rule: rule, zone: zone, parallel: parallel, sessionID: sessionID,
                ownWorktree: ownWorktree, box: box.written)
    }

    public var timeZone: TimeZone { TimeZone(identifier: zone) ?? .current }

    /// A terminal's command, written on a desktop: the phone starts no terminals, so it keeps running in one.
    public var isCommand: Bool {
        guard case .create(let action) = original?.action else { return false }
        return action.agent == AutomationText.terminalAgent
    }

    private var domain: DomainModel? { coordinator?.appStore.domain(id: domainID) }

    /// The conversations it can write to, oldest first.
    public var sessions: [CoveSession] {
        let open =
            domain?.sessions.values.filter {
                $0.archivedAt == nil && $0.summary.agent.id != AutomationText.terminalAgent
            } ?? []
        return open.sorted { ($0.openedAt.rawValue, $0.summary.id) < ($1.openedAt.rawValue, $1.summary.id) }
    }

    public func name(of session: CoveSession) -> String { domain?.sessionName(session.summary.id) ?? "" }

    /// The one it writes to, while that one is open.
    public var session: CoveSession? { sessions.first { $0.summary.id == sessionID } }

    /// A git project can give each run a worktree; a plain folder has none.
    public var canHaveWorktree: Bool {
        box.target?.place.projectID.flatMap { box.world?.project($0) }?.isGit == true
    }

    /// What it is called when nothing is written.
    public var defaultName: String { AutomationText.name(from: box.draftText) }

    public var canSave: Bool {
        guard !saving, rule.isComplete, !neverRuns, box.attachments.allSatisfy(\.isReadyToSend),
            !box.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return false }
        return sessionID == nil ? action != nil : session != nil
    }

    /// Asks the hub for the next times of the rule as it is written.
    public func loadTimes() async {
        let (asked, askedZone) = (rule, zone)
        var next: [Date]?
        if asked.isComplete, let coordinator {
            next = try? await coordinator.nextRuns(of: asked, zone: askedZone, in: domainID)
        }
        guard !Task.isCancelled, asked == rule, askedZone == zone else { return }
        // Not known is neither the times of the rule before nor a rule that never comes.
        times = next ?? []
        neverRuns = next?.isEmpty == true
    }

    private var action: TaskAction? {
        if let sessionID {
            return .send(.init(session: sessionID, prompt: box.draftText, attachments: box.taskFiles.map(\.sent)))
        }
        guard case .create(let kept) = original?.action, isCommand else {
            return box.launchAction(own: ownWorktree && canHaveWorktree).map(TaskAction.create)
        }
        guard var command = box.place(kept, own: ownWorktree && canHaveWorktree) else { return nil }
        command.prompt = box.draftText
        command.attachments = box.taskFiles.map(\.launched)
        return .create(command)
    }

    /// Whether it was saved; what refused it is in `failure`.
    public func save() async -> Bool {
        guard canSave, let action, let coordinator else { return false }
        saving = true
        failure = nil
        defer { saving = false }
        let written = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let name =
            [written, defaultName].first { !$0.isEmpty } ?? NSLocalizedString("Untitled", comment: "An automation")
        let triggers: TaskTriggers = [.schedule(.init(rule: rule, timezone: zone))]
        let parallel = sessionID == nil ? parallel : 1
        do {
            guard let client = coordinator.client(for: domainID) else { throw CoveCallError.notConnected }
            if let original {
                let changes = TaskUpdateParams.Changes(
                    name: name, triggers: triggers, action: action, maxRunning: parallel)
                _ = try await client.call(
                    CoveOps.taskUpdate, .init(task: original.id, changes: changes, version: original.version))
            } else {
                _ = try await client.call(
                    CoveOps.taskCreate,
                    .init(
                        requestID: UUIDv7.generate(), name: name, triggers: triggers, action: action,
                        maxRunning: parallel))
            }
            return true
        } catch {
            failure = SessionFailure.automation(.saveAutomation, error)
            return false
        }
    }
}

extension AutomationText {
    /// The agent id of a plain terminal: an automation's message is a command there.
    public static let terminalAgent = "shell"
}

/// A file of an automation's message: uploaded, by its reference.
struct TaskFile: Equatable {
    let ref: String
    let name: String
    let isImage: Bool

    var launched: TaskAction.Create.AttachmentCreate { .init(ref: ref, as: isImage ? .image : .attachment) }
    var sent: TaskAction.Send.AttachmentSend { .init(ref: ref, as: isImage ? .image : .attachment) }
}

extension TaskAction.Create {
    fileprivate var files: [TaskFile] {
        attachments.map { TaskFile(ref: $0.ref, name: $0.name ?? $0.ref, isImage: $0.as == .image) }
    }
}

extension TaskAction.Send {
    fileprivate var files: [TaskFile] {
        attachments.map { TaskFile(ref: $0.ref, name: $0.name ?? $0.ref, isImage: $0.as == .image) }
    }
}

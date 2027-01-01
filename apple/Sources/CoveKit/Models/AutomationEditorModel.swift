import Foundation
import Observation

/// The dialog that makes or changes an automation (`design/modules.md` §2). Where it works, with which agent and what
/// it says is the new-session page's own box, on a model of its own: saved with the automation instead of sent.
@MainActor
@Observable
public final class AutomationEditorModel: Identifiable {
    public let domainID: String
    /// The one being changed, as it was read: a run that starts meanwhile doesn't touch what is being written.
    public let original: CoveTask?
    public var event: PluginEventSelection? { didSet { failure = nil } }
    public var destination = EventDestination() {
        didSet {
            switch destination.mode {
            case .topic: sessions = .written(destination.topic?.lead ?? "")
            case .session: sessions = .written(destination.session?.id ?? "")
            case .same: sessions = .same
            default: sessions = .each
            }
        }
    }
    public var name: String
    public var rule: Rule { didSet { failure = nil } }
    public var zone: String { didSet { failure = nil } }
    public var whileRunning: WhileRunning
    public var sessions: AutomationSessions {
        didSet { if !canRunSeveral, whileRunning.count > 1 { whileRunning = .queue } }
    }
    /// A worktree of its own for each run.
    public var ownWorktree: Bool
    /// Closes a session it opened once the run succeeded.
    public var closesSession: Bool
    /// A run that went well says so: a notification and the inbox.
    public var reports: Bool
    public let box: NewSessionModel
    public private(set) var times: [Date] = []
    /// The rule means nothing, or its time is over.
    public private(set) var neverRuns = false
    public private(set) var saving = false
    public var failure: SessionFailure?

    @ObservationIgnored public private(set) weak var coordinator: AppCoordinator?
    @ObservationIgnored private let opened: Written

    /// What tells whether something was changed.
    private struct Written: Equatable {
        let name: String
        let rule: Rule
        let zone: String
        let whileRunning: WhileRunning
        let sessions: AutomationSessions
        let ownWorktree: Bool
        let closesSession: Bool
        let reports: Bool
        let box: NewSessionModel.Written
    }

    public init(coordinator: AppCoordinator, domainID: String, original: CoveTask? = nil) {
        let box = NewSessionModel(store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { _ in 0 })
        var (sessions, own) = (original?.sameSession == true ? AutomationSessions.same : .each, false)
        switch original?.action {
        case .create(let action):
            own = action.newWorktree
            box.start(in: domainID, prompt: action.prompt, files: action.files, launch: action)
        case .send(let action):
            sessions = .written(action.session)
            box.start(in: domainID, prompt: action.prompt, files: action.files)
        case .unknown, nil:
            box.start(in: domainID, prompt: "", files: [])
        }
        let opened = Written(
            name: original?.name ?? "",
            rule: original?.schedule?.rule ?? .weekdays(time: "09:00"),
            zone: original?.schedule?.timezone ?? TimeZone.current.identifier, whileRunning: WhileRunning(original),
            sessions: sessions, ownWorktree: own, closesSession: original?.closeSession == true,
            reports: original?.report != false, box: box.written)
        self.coordinator = coordinator
        self.domainID = domainID
        self.original = original
        self.box = box
        self.opened = opened
        event = original?.event
        name = opened.name
        rule = opened.rule
        zone = opened.zone
        whileRunning = opened.whileRunning
        self.sessions = opened.sessions
        ownWorktree = opened.ownWorktree
        closesSession = opened.closesSession
        reports = opened.reports
        if case .send(let action) = original?.action {
            if let id = action.topic {
                destination.select(
                    .init(id: id, title: domain?.topics[id]?.name ?? id, lead: action.session), for: .topic)
            } else {
                destination.select(
                    domain?.sessions[action.session].map { .init($0, device: "") }
                        ?? .init(id: action.session, title: action.session), for: .session)
            }
        } else if sessions == .same {
            destination.mode = .same
        }
    }

    public var hasChanges: Bool {
        original?.event != event || originalTopic != chosenTopic
            || opened
                != Written(
                    name: name, rule: rule, zone: zone, whileRunning: whileRunning,
                    sessions: sessions, ownWorktree: ownWorktree, closesSession: closesSession, reports: reports,
                    box: box.written)
    }

    public var timeZone: TimeZone { TimeZone(identifier: zone) ?? .current }

    /// A terminal's command, written on a desktop: the phone starts no terminals, so it keeps running in one.
    public var isCommand: Bool {
        guard case .create(let action) = original?.action else { return false }
        return action.agent == AutomationText.terminalAgent
    }

    /// A command's terminal closes itself, and a session it only writes to is not its own to close.
    public var canCloseSession: Bool { !writes && !isCommand }

    /// Whether its domain has an inbox for a result to go to.
    public var hasInbox: Bool { domain?.hasModule(.inbox) == true }

    public var domain: DomainModel? { coordinator?.appStore.domain(id: domainID) }

    /// The session the one being changed writes to: `cove task` can name one that is there.
    public var writtenSession: String? {
        guard case .send(let action) = original?.action else { return nil }
        return action.session
    }

    /// What that session is called while it is open.
    public func openSessionName(_ id: String) -> String? {
        guard let session = domain?.sessions[id], session.archivedAt == nil else { return nil }
        return domain?.sessionName(id)
    }

    /// Whether it only writes to a session that is there: it opens none of its own.
    public var writes: Bool { if case .written = sessions { true } else { false } }

    /// A session takes one message at a time.
    public var canRunSeveral: Bool { sessions == .each }

    /// A git project can give each run a worktree; a plain folder has none.
    public var canHaveWorktree: Bool {
        box.target?.place.projectID.flatMap { box.world?.project($0) }?.isGit == true
    }

    /// What it is called when nothing is written.
    public var defaultName: String { AutomationText.name(from: box.draftText) }

    private var originalTopic: String? {
        if case .send(let action) = original?.action { return action.topic }
        return nil
    }
    /// Picks a kind of event, or leaves one of several out; one of another plugin takes the place of those there were,
    /// from every source again. A new automation says what the first one suggests until something else is written.
    public func pick(_ kind: PluginEventType, of sender: DomainPlugins.Sender) {
        guard var now = event, now.plugin == sender.id else {
            let before = event.flatMap { event in
                domain?.plugins.kinds(event.plugin)?.first { event.types.contains($0.type) }
            }
            event = .init(plugin: sender.id, types: [kind.type])
            guard original == nil else { return }
            if box.draftText == before?.prompt ?? "" { box.draftText = kind.prompt ?? "" }
            if !name.isEmpty, name == before?.name { name = kind.name }
            return
        }
        // A version without one of them leaves that one behind.
        now.types.removeAll { type in !sender.kinds.contains { $0.type == type } }
        if let index = now.types.firstIndex(of: kind.type) {
            now.types.remove(at: index)
        } else {
            now.types.append(kind.type)
        }
        // The last one stays.
        if !now.types.isEmpty { event = now }
    }

    private var chosenTopic: String? { writes && destination.mode == .topic ? destination.topic?.id : nil }

    public var canSave: Bool {
        guard !saving, box.attachments.allSatisfy(\.isReadyToSend) else { return false }
        if let event {
            guard !isCommand, domain?.plugins.valid(event) == true else { return false }
        } else if !rule.isComplete || neverRuns || box.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            return false
        }
        if case .written(let id) = sessions { return !id.isEmpty }
        return action != nil
    }

    /// Asks the hub for the next times of the rule as it is written.
    public func loadTimes() async {
        let (asked, askedZone) = (rule, zone)
        var next: [Date]?
        if event == nil, asked.isComplete, let coordinator {
            next = try? await coordinator.nextRuns(of: asked, zone: askedZone, in: domainID)
        }
        guard !Task.isCancelled, asked == rule, askedZone == zone else { return }
        // Not known is neither the times of the rule before nor a rule that never comes.
        times = next ?? []
        neverRuns = next?.isEmpty == true
    }

    private var action: TaskAction? {
        if case .written(let id) = sessions {
            return .send(
                .init(session: id, topic: chosenTopic, prompt: box.draftText, attachments: box.taskFiles.map(\.sent)))
        }
        let own = ownWorktree && canHaveWorktree
        // How its sessions start is kept word for word until something of it is changed, also where it leaves the model
        // to the agent: another start would end the session it goes on in.
        guard case .create(let kept) = original?.action, isCommand || box.written.starts(as: opened.box) else {
            return box.launchAction(own: own).map(TaskAction.create)
        }
        guard var action = box.place(kept, own: own) else { return nil }
        action.prompt = box.draftText
        action.attachments = box.taskFiles.map(\.launched)
        return .create(action)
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
        let triggers: TaskTriggers = [event?.trigger ?? .schedule(.init(rule: rule, timezone: zone))]
        let closes = closesSession && canCloseSession
        let same = sessions == .same
        // A choice left alone is saved as it was: the picker has no word for skipping next to several at once.
        let full = whileRunning == opened.whileRunning ? original?.whenFull?.rawValue : nil
        let whenFull = full ?? whileRunning.full
        do {
            guard let client = coordinator.client(for: domainID) else { throw CoveCallError.notConnected }
            if let original {
                let changes = TaskUpdateParams.Changes(
                    name: name, triggers: triggers, action: action, maxRunning: whileRunning.count,
                    whenFull: .init(rawValue: whenFull), closeSession: closes, sameSession: same,
                    report: reports)
                _ = try await client.call(
                    CoveOps.taskUpdate,
                    .init(
                        task: original.id, accountSelection: true, explicitChange: true, changes: changes,
                        version: original.version))
            } else {
                _ = try await client.call(
                    CoveOps.taskCreate,
                    .init(
                        requestID: UUIDv7.generate(), name: name, triggers: triggers, action: action,
                        maxRunning: whileRunning.count, whenFull: .init(rawValue: whenFull),
                        closeSession: closes, sameSession: same, report: reports))
            }
            return true
        } catch {
            failure = SessionFailure.automation(.saveAutomation, error)
            return false
        }
    }
}

/// A run starts a session, reuses the first, or writes to a session or topic lead.
public enum AutomationSessions: Hashable, Sendable {
    case each
    case same
    case written(String)
}

/// What becomes of a time that comes while a run goes on: it waits, is left out, or runs next to it, up to that many.
public enum WhileRunning: Hashable, Sendable {
    case queue
    case skip
    case atOnce(Int)

    init(_ task: CoveTask?) {
        let count = task?.maxRunning ?? 1
        self = count > 1 ? .atOnce(count) : task?.whenFull == .skip ? .skip : .queue
    }

    var count: Int { if case .atOnce(let count) = self { count } else { 1 } }
    var full: String { self == .skip ? "skip" : "queue" }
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

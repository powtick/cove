import AgentBridgeKit
import Foundation
import Observation

/// Observable state and controller for one open session (conversation).
///
/// Wraps ``DomainClient`` and ``FileTransferClient`` while exposing only CoveKit-owned
/// view models so the SwiftUI app layer stays free of `AgentBridgeKit` imports (code rule C11).
@MainActor
@Observable
public final class SessionDetailModel: AttachmentComposer {
    public nonisolated let scopedID: ScopedSessionID
    public var domainID: String { scopedID.domainID }
    public var sessionID: String { scopedID.sessionID }

    // MARK: Projected Session State
    public internal(set) var header: SessionHeaderProjection
    public internal(set) var composerConfig = ComposerConfig(options: [])
    public let modelMenu = ModelMenu()
    public internal(set) var writingModel: ModelSelection?
    public internal(set) var switchingTo: ModelSelection?
    /// A prompt receipt can beat the session row carrying the new provider and run.
    var awaitingModelUpdate: ModelSelection?
    @ObservationIgnored var switches = SessionSwitchHistory()
    @ObservationIgnored var orderedSwitchFailures: [(at: Date, row: ModelSwitchFailure)] = []
    public internal(set) var switchedInputs: [String: ModelSwitchLine] = [:]
    public internal(set) var switchedMessages: [String: ModelSwitchLine] = [:]
    /// Keyed by preceding turn. nil is before the first loaded turn.
    public internal(set) var switchFailures: [String?: [ModelSwitchFailure]] = [:]
    public internal(set) var background: SessionBackground
    public var agentPath: [String] = []
    public private(set) var notificationRevision = 0
    private var requestedRoot: String?
    private var requestedReceipt: String?
    public struct NotificationReceipt: Equatable, Sendable {
        public let rowID: String
        public let receiptID: String
    }
    public private(set) var notificationReceipt: NotificationReceipt?
    public internal(set) var turns: [TimelineTurn] = [] {
        didSet { historyTargets = HistoryTarget.index(turns) }
    }
    private(set) var historyTargets: [String: HistoryTarget] = [:]
    public internal(set) var sendingMessages: [SendingMessageProjection] = []
    public internal(set) var pendingCard: PendingInteractionCard?
    public internal(set) var stepChecklist: StepChecklistProjection?
    public internal(set) var asyncQuestions: [TimelineAsyncMessage] = []
    public internal(set) var queuedInputs: [QueuedInputProjection] = []
    public internal(set) var canResumeFirstQueuedInput = false
    public internal(set) var latestSentInputID: String?
    public var displayDotState: SessionDotState { visibleComposerBlock == nil ? header.dotState : .offline }
    public var devicePlatform: Device.Platform {
        let id = domainModel.sessions[sessionID]?.device ?? header.deviceID
        return domainModel.devices[id]?.platform ?? header.devicePlatform
    }
    /// Session-level error details for the timeline tail, hidden when any loaded turn renders the same error.
    public var tailErrorDetails: String? { SessionProjector.tailErrorDetails(header: header, turns: turns) }
    public var awaitingResend: Bool {
        header.queuePause == .awaitsResend || unsent.values.contains { $0.retry != nil }
    }
    internal var localQueue: [HeldMessage] = []
    public internal(set) var hasMoreBefore = false
    public internal(set) var beforeCursor: String?
    public internal(set) var forkedFrom: SessionForkOrigin?

    // MARK: Local UI State
    public var commandMenu: SessionCommandMenu?
    public internal(set) var commandNotice: SessionFailure?
    public var draftText = "" {
        didSet { if oldValue != draftText { commandNotice = nil } }
    }
    public var attachments: [DraftAttachmentItem] = []
    @ObservationIgnored public var readingPosition: SessionReadingPosition?
    /// The last finished turn whose answer was on this device's screen.
    @ObservationIgnored public var shownAnswer: String?
    public var expandedSteps: Set<String> = []
    public var expandedTurns: Set<String> = []
    /// Non-blocking async reply & question state, strictly separate from `draftText`.
    public var asyncReplyTarget: TimelineAsyncMessage?
    public var asyncReplyDrafts: [String: String] = [:]
    public var asyncQuestionDrafts: [String: AsyncQuestionDraft] = [:]
    public var dismissedAsyncQuestions: Set<String> = []
    public internal(set) var submittingAsyncItems: Set<String> = []
    public internal(set) var asyncErrors: [String: String] = [:]
    var asyncAttempts: [String: Int] = [:]
    var syncedAsyncReceipts: [String: TimelineAsyncReplyState] = [:]
    public internal(set) var localAsyncReceipts: [String: TimelineAsyncReplyState] = [:]

    var historyActionPending = false
    public var activePreview: HistoryActionPreview?
    /// The rewind preview's “Undo file changes too” switch; on by default when the agent can put files back.
    public var rewindRestoresFiles = false
    public var resumePreview: SessionResumePreview?
    public internal(set) var resumingSince: Date?
    public var isResuming: Bool { resumingSince != nil }
    var resumeRejected = false
    var fileHome: String?
    var fileRepository: Bool?

    // MARK: Transient Activity & Error Flags
    public internal(set) var isSubscribing = false
    public internal(set) var isLoadingHistory = false
    public internal(set) var historyFailed = false
    public internal(set) var isSending = false
    public internal(set) var isInterrupting = false
    var answers = InteractionAnswerState.ready
    public internal(set) var isClosing = false
    /// What the last action failed at, said once at the end of the conversation (states.md §1).
    public var failure: SessionFailure?
    /// The queued message `failure` is about, while that is because it could no longer be changed.
    var lateInput: String?
    /// Counts messages that did not go out, so the view can play the send-failure haptic once each.
    public internal(set) var sendFailures = 0
    public var unknownRequest: UnknownRequestNotice?

    internal let client: DomainClient
    internal let domainModel: DomainModel
    internal let fileTransfer: FileTransferClient?
    internal let localDeviceLabel: String
    internal var currentEpoch = 1
    internal var currentRunID: String?
    internal var lastSeenActivityISO: String?
    internal var localSendingMessages: [SendingMessageProjection] = []
    /// Only locally rejected inputs can be deleted. A final rejection has no retry request.
    struct UnsentInput {
        let retry: Command?
        let originalAttachments: [DraftAttachmentItem]
    }
    var unsent: [String: UnsentInput] = [:]
    /// Messages written while the hub was out of reach but not yet for long (states.md §2), oldest first.
    internal var heldMessages: [HeldMessage] = []
    /// The silent period ended with messages held and one more connection attempt is under way.
    internal var heldLastTry = false
    let noticeGate = ComposerNoticeGate()
    @ObservationIgnored var onLocalSendFailed: ((String, String) -> Void)?
    @ObservationIgnored var onLocalSendCleared: ((String) -> Void)?

    internal struct HeldMessage {
        let bubble: SendingMessageProjection
        let request: Command
        var originalAttachments: [DraftAttachmentItem] = []
        var deferred = true

        var queueRow: QueuedInputProjection {
            // One on its way to the hub can't be withdrawn until the hub has it.
            QueuedInputProjection(
                id: bubble.id, text: bubble.text, attachmentCount: bubble.attachments.count, editable: deferred)
        }
    }

    private(set) var hasSubscribed = false
    private var hasSnapshot = false
    public init(
        scopedID: ScopedSessionID,
        client: DomainClient,
        domainModel: DomainModel,
        fileTransfer: FileTransferClient? = nil,
        localDeviceLabel: String = "iPhone"
    ) {
        self.scopedID = scopedID
        self.client = client
        self.domainModel = domainModel
        self.fileTransfer = fileTransfer
        self.localDeviceLabel = localDeviceLabel

        let initialSession = domainModel.sessions[scopedID.sessionID]
        let device = initialSession.flatMap { domainModel.devices[$0.device] }
        let initial = SessionProjector.project(
            domainID: scopedID.domainID,
            sessionID: scopedID.sessionID,
            snapshot: nil,
            coveSession: initialSession,
            status: nil,
            streamedTexts: [:],
            deviceName: device?.name ?? initialSession?.device ?? "",
            devicePlatform: device?.platform ?? .linux,
            deviceOnline: device?.nodeOnline ?? true,
            domainReachable: domainModel.isReachable,
            sessionTitles: domainModel.peers.titles,
            taskNames: domainModel.taskNames,
            deviceNames: domainModel.deviceNames
        )
        self.header = initial.header
        let now = Timestamp(domainModel.now())
        background = SessionBackground(
            snapshot: BackgroundSnapshot(
                session: scopedID.sessionID, title: initial.header.displayTitle, now: now,
                capabilities: .init(), state: .init(presence: .unknown, activity: .unknown, since: now, fresh: false),
                turns: [], items: [], interactions: [], tails: [:], events: [:]))
    }

    /// Resolve a notification against this session's index, including when the app launched cold.
    public func openFromPush(rootAgent: String?, receiptID: String? = nil) {
        notificationRevision += 1
        agentPath = []
        notificationReceipt = nil
        requestedRoot = rootAgent
        requestedReceipt = rootAgent == nil ? receiptID : nil
        resolveNotification()
    }

    public func takeNotificationReceipt() -> NotificationReceipt? {
        defer { notificationReceipt = nil }
        return notificationReceipt
    }

    private func resolveNotification() {
        guard hasSnapshot else { return }
        if let id = requestedRoot {
            requestedRoot = nil
            guard let entry = background[id], entry.group == .agent, entry.root else { return }
            agentPath = [id]
        }
        // Look once in the projected snapshot. Never jump later when a pending request is answered.
        guard let receiptID = requestedReceipt else { return }
        requestedReceipt = nil
        locateNotificationReceipt(receiptID)
    }

    func locateNotificationReceipt(_ receiptID: String) {
        guard
            let turn = turns.last(where: { turn in
                turn.items.contains { item in
                    if case .receipt(let receipt) = item { return receipt.id == receiptID }
                    return false
                }
            })
        else { return }
        notificationReceipt = NotificationReceipt(rowID: turn.scrollID, receiptID: receiptID)
    }

    /// Subscribes to the session snapshot and live event stream.
    public func subscribe(tailTurns: Int = SharedConstants.sessionTailTurns) async {
        guard !hasSubscribed, !isSubscribing else { return }
        isSubscribing = true
        failure = nil
        switches.hadPending = pendingModel != nil
        await refreshFromClient()
        guard isSubscribing, !Task.isCancelled else {
            isSubscribing = false
            return
        }

        do {
            let result = try await client.subscribeToDetail(
                sessionID: sessionID, owner: ObjectIdentifier(self), tailTurns: tailTurns
            ) { [weak self] result in
                await self?.finishSubscription(result)
            }
            if let result {
                await finishSubscription(.success(result))
            } else if isSubscribing && header.isCached {
                // The restored draft stays read-only until a fresh snapshot or session/synced.
                hasSubscribed = true
                isSubscribing = false
            }
        } catch {
            await finishSubscription(.failure(error))
        }
    }

    private func finishSubscription(_ result: Result<SubscribeResult, any Error>) async {
        guard isSubscribing || hasSubscribed else { return }
        switch result {
        case .success(let result):
            // Already open and cached pages follow the normal sessionChanged/synced events.
            if failure?.action == .refresh { failure = nil }
            guard !hasSubscribed else { return }
            defer { isSubscribing = false }
            recordSubscription(result)
            await refreshFromClient()
            guard !Task.isCancelled else { return }
            await refreshSwitchHistory()
            await restoreReadingHistory()
            guard !Task.isCancelled else { return }
            if header.isArchived {
                await loadResumePreview()
            } else {
                await markSeenIfNeeded()
            }
        case .failure(let error):
            if hasSubscribed { return refreshFailed(error) }
            isSubscribing = false
            failure = SessionFailure(action: .open, error: error, machine: header.deviceName)
        }
    }

    /// Record the subscription reply before fetching its projected state from the domain actor.
    func recordSubscription(_ result: SubscribeResult) {
        hasSubscribed = true
        switch result {
        case .snapshot(let value):
            currentRunID = value.snapshot.session.run?.id
        case .replay(let value):
            currentEpoch = value.cursor.epoch
        case .unknown:
            break
        }
    }

    /// Unsubscribes from the session.
    public func unsubscribe() async {
        isSubscribing = false
        hasSubscribed = false
        hasSnapshot = false
        await client.unsubscribeFromDetail(sessionID: sessionID, owner: ObjectIdentifier(self))
    }

    /// Re-projects session header, turns, cards, and queued inputs from the latest `DomainClient` snapshot.
    public func refreshFromClient() async {
        let (snapshot, status, streamed, current) = await client.sessionPresentationInputs(for: sessionID)
        let synced = hasSubscribed && current
        let coveSession = domainModel.sessions[sessionID]
        let deviceID = coveSession?.device ?? snapshot?.session.host?.id ?? ""
        let device = domainModel.devices[deviceID]

        let wasBlocked = awaitingResend || header.startupBlocked
        if let snapshot {
            let update = BackgroundSnapshot(snapshot)
            if snapshot.cursor.epoch != currentEpoch {
                background = SessionBackground(snapshot: update)
            } else {
                background.apply(update)
            }
            background.streams = streamed
            currentEpoch = snapshot.cursor.epoch
            currentRunID = snapshot.session.run?.id
            let tracked = Set(snapshot.inputs.map(\.id))
            var messages: [String: String] = [:]
            let confirmed = SessionProjector.confirmedInputs(in: snapshot, collectItemIDs: false) { item, id in
                switches.merge(item.ext, inputID: id)
                if item.hidden != true, messages[id] == nil { messages[id] = item.id }
            }.inputIDs
            switches.messageIDs = messages
            for input in snapshot.inputs { switches.merge(input.ext, inputID: input.id) }
            let settled = tracked.union(confirmed)
            for id in unsent.keys where settled.contains(id) { onLocalSendCleared?(id) }
            localSendingMessages.removeAll { settled.contains($0.id) }
            localQueue.removeAll { settled.contains($0.bubble.id) }
            heldMessages.removeAll { settled.contains($0.bubble.id) }
            if !unsent.isEmpty { unsent = unsent.filter { !settled.contains($0.key) } }
            for input in snapshot.inputs
            where input.kind == .prompt && !input.isFinal && !confirmed.contains(input.id)
                && (input.state == .unknown || input.state == .failed)
            {
                if !sendingMessages.contains(where: { $0.id == input.id && $0.failure != nil }) { sendFailures += 1 }
            }
        }

        let projected = SessionProjector.project(
            domainID: domainID,
            sessionID: sessionID,
            snapshot: snapshot,
            coveSession: coveSession,
            status: status,
            streamedTexts: streamed,
            localSending: localSendingMessages,
            deviceName: device?.name ?? snapshot?.session.host?.name ?? deviceID,
            devicePlatform: device?.platform ?? .linux,
            deviceOnline: device?.nodeOnline ?? true,
            domainReachable: domainModel.isReachable,
            sessionTitles: domainModel.peers.titles,
            taskNames: domainModel.taskNames,
            deviceNames: domainModel.deviceNames,
            creations: domainModel.peers.creations(by: sessionID, devices: domainModel.deviceNames),
            localDeviceID: domainModel.record.deviceID,
            background: background,
            cached: snapshot != nil && !synced
        )

        background.creationsByItem = projected.creationsByItem
        header = projected.header
        let options = header.configOptions
        let launch = domainModel.launchOptions(deviceID: deviceID, agentID: header.agentID)
        let config = ComposerConfig(
            options: options, launchOptions: launch,
            canSetConfig: snapshot?.session.capabilities["session.config@1"] != nil)
        if composerConfig != config {
            composerConfig = config
            switches.dirty = !switches.receipts.isEmpty
        }
        turns = projected.turns
        projectSwitches(reposition: !switches.receipts.isEmpty)
        sendingMessages = projected.sendingMessages
        pendingCard = synced ? projected.pendingCard : nil
        stepChecklist = projected.stepChecklist
        asyncQuestions = projected.asyncQuestions
        if synced {
            reconcileAsyncReplies(projected.asyncReplies)
        }
        answers.reconcile(pendingCard)
        if failure?.action == .answer && answerFailure == nil { failure = nil }
        queuedInputs = synced ? projected.queuedInputs : []
        canResumeFirstQueuedInput = synced && projected.canResumeFirstQueuedInput
        for held in localQueue {
            queuedInputs.append(held.queueRow)
        }
        settleLateInput()
        hasMoreBefore = synced && projected.hasMoreBefore
        beforeCursor = projected.beforeCursor
        forkedFrom = projected.forkedFrom
        hasSnapshot = synced
        resolveNotification()

        // A late acknowledgement may release the queue without a tap on this device.
        if wasBlocked && !awaitingResend && header.canSendPrompt {
            Task { await deliverHeldMessages() }
        }
        if !header.isWorking {
            isInterrupting = false
        }
    }

    /// Routes live events from ``DomainClient`` belonging to this session.
    public func handleEvent(_ event: DomainClientEvent) async {
        switch event {
        case .abpEvent(let output):
            await handleABPOutput(output)

        case .connected:
            awaitingModelUpdate = nil
            if hasSubscribed { await refreshSwitchHistory() }
        case .topicChanged(let change):
            switch change {
            case .sessions(let delta):
                if let row = delta.upserts?.first(where: { $0.summary.id == sessionID }) {
                    awaitingModelUpdate = nil
                    await observeSwitch(row.pendingSwitch)
                } else if delta.removes?.contains(sessionID) == true {
                    awaitingModelUpdate = nil
                    switches.hadPending = false
                }
                await refreshFromClient()
            case .devices:
                await refreshFromClient()
            default:
                break
            }

        case .hostChanged(let host):
            if host.host.id == domainModel.host(forDeviceID: header.deviceID)?.host.id {
                await refreshFromClient()
            }

        case .stateChanged(let state):
            await refreshFromClient()
            connectionChanged(to: state)

        default:
            break
        }
    }

    private func handleABPOutput(_ output: ClientOutput) async {
        switch output {
        case .inputClosed(let sid, let input) where sid == sessionID:
            if let target = SessionProjector.asyncReplyTarget(ext: input.ext) {
                closeAsyncInput(input.id, for: target, cancelled: input.state == .cancelled)
            }
        case .sessionChanged(let sid) where sid == sessionID:
            // A fresh snapshot is ready immediately. Replay waits for session/synced.
            if header.isCached {
                guard await client.isSessionSynced(sessionID) else { return }
            }
            await refreshFromClient()
            await markSeenIfNeeded()

        case .synced(let sid) where sid == sessionID:
            await refreshFromClient()
            await markSeenIfNeeded()

        case .status(let sid) where sid == sessionID,
            .stream(let sid, _) where sid == sessionID:
            await refreshFromClient()

        case .resync(let sid, _, let after) where sid == sessionID:
            await resync(after: after)

        default:
            break
        }
    }

    /// Marks the latest activity timestamp seen on the hub (only moves forward).
    public func markSeenIfNeeded() async {
        guard !header.isArchived, domainModel.isReachable else { return }
        guard let coveSession = domainModel.sessions[sessionID] else { return }
        let latest = coveSession.summary.lastActivityAt.rawValue
        guard !latest.isEmpty, latest != lastSeenActivityISO else { return }
        if let seen = coveSession.seenAt?.rawValue, seen >= latest {
            lastSeenActivityISO = latest
            return
        }
        lastSeenActivityISO = latest
        _ = try? await client.call(
            CoveOps.sessionMarkSeen,
            SessionMarkSeenParams(session: sessionID, seenAt: Timestamp(rawValue: latest))
        )
    }
}

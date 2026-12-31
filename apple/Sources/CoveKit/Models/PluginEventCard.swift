import AgentBridgeKit
import Foundation
import Observation

extension AppCoordinator {
    public func eventPage(_ params: PluginEventsParams, in domain: DomainModel) async throws -> PluginEventsResult {
        #if DEBUG
            if let sample = inbox.sampleEvents { return sample.list(params, in: domain) }
        #endif
        guard let client = client(for: domain.id) else { throw CoveCallError.notConnected }
        return try await client.call(CoveOps.pluginEvents, params)
    }

    fileprivate func deliver(_ params: PluginDeliverParams, in domain: DomainModel) async throws -> PluginDeliverResult
    {
        #if DEBUG
            if let sample = inbox.sampleEvents { return try sample.deliver(params, in: domain) }
        #endif
        guard let client = client(for: domain.id) else { throw CoveCallError.notConnected }
        return try await client.call(CoveOps.pluginDeliver, params)
    }
}

/// What was written on an event's card, where it goes, and where sending it stands. Events that wait together share it,
/// and it is kept while their card is closed, until they are handed over.
@MainActor @Observable
public final class EventDraft {
    /// A hand-over: the session it went to, and the receipt the next one of the same events is asked for with.
    public struct Given: Hashable, Sendable {
        public let session: String
        let receipt: String?
    }

    /// What a press of Send was about, as the person sees it.
    struct Pressed: Hashable {
        let mode: EventDestination.Mode
        let choice: String?
        let agent: String?
        let place: NewSessionTarget?
        let text: String
    }

    /// Where a new session starts, and with which agent.
    public let box: NewSessionModel
    public internal(set) var text = ""
    var picked: EventDestination?
    public internal(set) var sending: Date?
    public internal(set) var failure: PluginFailure?
    /// Whether the last press handed the events over is not known.
    public internal(set) var unanswered = false
    /// What was sent last, word for word with its id: the same pressed again is that request again, so the hub hands the
    /// events over once.
    var last: (pressed: Pressed, params: PluginDeliverParams)?
    public internal(set) var sent: Given?

    init(coordinator: AppCoordinator, domain: String) {
        box = NewSessionModel(store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { _ in 0 })
        box.start(in: domain, prompt: "", files: [], launch: coordinator.inbox.eventLaunch[domain])
    }
}

/// An event's card (`design/inbox.md` §6): what it said when it was opened, and its action area. Whatever comes after its
/// event is not on it, nor in what its buttons do.
@MainActor @Observable
public final class PluginEventCard {
    public struct Content: Sendable {
        public let info: PluginGetResult
        public let event: PluginEvent
        /// How many wait with it from before.
        public let earlier: Int
        let destination: EventDestination
        public let offers: EventOffers
        /// Its last hand-over, where a person made one.
        let receipt: String?
    }

    let coordinator: AppCoordinator
    public let domain: DomainModel
    public let plugin: String
    public let id: String
    /// What waits in the inbox with it.
    private let entryID: String?
    @ObservationIgnored public private(set) lazy var draft = coordinator.inbox.eventDraft(
        [domain.id, plugin, entryID ?? id], in: domain.id)

    public private(set) var content: Content?
    public private(set) var unread: PluginFailure?
    public private(set) var gone = false
    /// The box is being written in, until the action area is left with nothing written.
    public private(set) var writing = false
    /// The plugin's suggestion stands in the box, as it is: left like that it was never written.
    public private(set) var suggested = false

    public init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, id: String, entry: String?) {
        self.coordinator = coordinator
        self.domain = domain
        self.plugin = plugin
        self.id = id
        entryID = entry
    }

    // MARK: What it says

    /// Once. What could not be read is asked for again.
    public func read() async {
        guard content == nil else { return }
        do {
            let page = try await coordinator.eventPage(.init(plugin: plugin, event: id, limit: 1), in: domain)
            let info = try await coordinator.pluginDetails(plugin, in: domain)
            guard let event = page.items.first else {
                gone = true
                return
            }
            let there = page.destinations
            content = Content(
                info: info, event: event, earlier: max(0, (page.entryCount ?? 1) - 1),
                destination: .init(there?.previous),
                offers: .init(sessions: there?.hasSessions == true, topics: there?.hasTopics == true),
                receipt: page.deliveryID)
            unread = nil
        } catch {
            if !Task.isCancelled { unread = PluginFailure(error) }
        }
    }

    public func retry() async {
        unread = nil
        await read()
    }

    /// Those that wait with it from before.
    public func earlier() -> EventPages? {
        guard let event = content?.event, let entry = event.entry else { return nil }
        return EventPages(after: event.id) { [coordinator, domain, plugin] after in
            try await coordinator.eventPage(
                .init(plugin: plugin, entry: entry, through: event.id, after: after, limit: EventPages.size), in: domain
            )
        }
    }

    // MARK: What becomes of it

    /// What waits in the inbox with it, as it is now; nothing once it is dealt with.
    public var entry: InboxItem? {
        guard draft.sent == nil, let key = content?.event.entry else { return nil }
        return coordinator.appStore.inboxItems.first { $0.id.domainID == domain.id && $0.id.entryID == key }
    }

    /// The session it went to.
    public var session: ScopedSessionID? {
        (draft.sent?.session ?? content?.event.session).map { ScopedSessionID(domainID: domain.id, sessionID: $0) }
    }

    /// Later and Done take what the card showed; what came since stays on the row.
    public func mark(_ target: InboxMove.Target) {
        guard let entry, let content else { return }
        coordinator.inbox.move(
            entry, to: target,
            shown: .init(
                through: content.event.id, title: content.event.title, at: content.event.at.rawValue,
                count: content.earlier + 1))
    }

    // MARK: Writing

    private var suggestion: String {
        content?.info.manifest.events.first { $0.type == content?.event.type }?.prompt ?? ""
    }
    public var text: String { suggested ? suggestion : draft.text }
    /// The action area asks where it goes, and its button says Send.
    public var answering: Bool { writing || !isBlank || draft.sending != nil }
    private var isBlank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The box was pressed: an empty one gets what the plugin suggests.
    public func begin() {
        guard !writing, isBlank else { return }
        writing = true
        suggested = !suggestion.isEmpty
    }

    public func write(_ text: String) {
        guard text != self.text else { return }
        writing = true
        suggested = false
        draft.text = text
    }

    /// The action area was left, its menus and pages with it.
    public func end() {
        writing = false
        suggested = false
    }

    public var destination: EventDestination {
        get { draft.picked ?? content?.destination ?? .init() }
        set {
            draft.picked = newValue
            draft.box.purpose = newValue.mode == .newTopic ? .topic(name: "") : .itself
        }
    }

    // MARK: Handing over

    public var target: PluginDeliverParams.Target? {
        let destination = destination
        switch destination.mode {
        case .session: return destination.session.map { .session($0.id) }
        case .topic: return destination.topic.map { .topic($0.id) }
        case .same: return nil
        case .newSession, .newTopic:
            let box = draft.box
            if box.usesTopicHome {
                guard let chosen = box.target, let agent = box.agent, agent.installed,
                    agent.id != AutomationText.terminalAgent, !box.modelMenu.loading
                else { return nil }
                let settings = NewSessionRules.launchSettings(agent.launchConfig, picks: box.picks)
                let model = box.selectedModel
                return .newTopic(
                    .init(
                        device: chosen.deviceID, agent: agent.id, config: model?.applying(to: settings) ?? settings,
                        service: model?.service))
            }
            guard let action = box.launchAction(own: false), action.agent != AutomationText.terminalAgent,
                let chosen = box.target, let place = NewSessionRules.createPlace(chosen.place)
            else { return nil }
            if destination.mode == .newSession {
                return .newSession(
                    .init(
                        device: action.device, agent: action.agent, place: place, config: action.config,
                        service: action.service))
            }
            return .newTopic(
                .init(
                    device: action.device, agent: action.agent, place: place, config: action.config,
                    service: action.service))
        }
    }

    /// What it showed and no more. Those that wait go up to the latest it had, whether or not the earlier ones were
    /// opened. Once handed over they go again only on the receipt the person has seen.
    private func params(to target: PluginDeliverParams.Target, _ content: Content) -> PluginDeliverParams {
        var params = PluginDeliverParams(requestID: UUIDv7.generate(), text: isBlank ? nil : text, target: target)
        if let sent = draft.sent {
            params.again = sent.receipt
            if sent.receipt == nil { params.events = [content.event.id] }
        } else if let entry = content.event.entry {
            (params.entry, params.through) = (entry, content.event.id)
        } else {
            (params.events, params.again) = ([content.event.id], content.receipt)
        }
        return params
    }

    /// The session it went to; nothing while it is not known to have gone.
    public func send() async -> ScopedSessionID? {
        let draft = draft
        guard let content, let target, draft.sending == nil else { return nil }
        let new = destination.mode == .newSession || destination.mode == .newTopic
        let pressed = EventDraft.Pressed(
            mode: destination.mode, choice: destination.selected?.id, agent: new ? draft.box.agent?.id : nil,
            place: new ? draft.box.target : nil, text: text)
        let params: PluginDeliverParams
        if let last = draft.last, last.pressed == pressed {
            params = last.params
        } else {
            params = self.params(to: target, content)
        }
        draft.last = (pressed, params)
        // From here on it is what was written.
        draft.text = pressed.text
        end()
        (draft.sending, draft.failure, draft.unanswered) = (Date(), nil, false)
        defer { draft.sending = nil }
        do {
            let answer = try await coordinator.deliver(params, in: domain)
            if new, let launch = draft.box.launchAction(own: false) {
                coordinator.inbox.eventLaunch[domain.id] = launch
                await coordinator.rememberLastAgent(launch.agent)
            }
            (draft.sent, draft.text) = (.init(session: answer.session, receipt: answer.inputID), "")
        } catch CoveCallError.rpc(let rpc) where rpc.matches(.conflict) && rpc.rawData?["session"]?.stringValue != nil {
            // Another device was first.
            draft.sent = .init(
                session: rpc.rawData?["session"]?.stringValue ?? "", receipt: rpc.rawData?["input_id"]?.stringValue)
        } catch {
            draft.unanswered = Self.isUnanswered(error)
            draft.failure = PluginFailure(error)
            // Still to be sent, whatever was written: an empty box takes no suggestion now, or it were another request.
            writing = true
            if !draft.unanswered { draft.last = nil }
            return nil
        }
        draft.last = nil
        return session
    }

    private static func isUnanswered(_ error: any Error) -> Bool {
        if case CoveCallError.rpc(let rpc) = error { return rpc.matches(.resultUnknown) }
        return InboxModel.decisionUncertain(error)
    }

    /// The session's name and agent; one closed long ago is not in the lists and is looked up.
    public func recipient() async -> EventDestination.Choice? {
        guard let id = session?.sessionID else { return nil }
        if let known = domain.sessions[id] { return .init(known, device: "") }
        return try? await coordinator.destinations(in: domain, kind: .session, session: id).items.first
    }
}

import AgentBridgeKit
import Foundation
import Observation

extension AppCoordinator {
    public func eventPage(_ params: PluginEventsParams, in domain: DomainModel) async throws -> PluginEventsResult {
        #if DEBUG
            if let sample = inbox.sampleEvents { return sample.list(params) }
        #endif
        guard let client = client(for: domain.id) else { throw CoveCallError.notConnected }
        return try await client.call(CoveOps.pluginEvents, params)
    }
}

@MainActor @Observable
public final class PluginEventCard {
    let coordinator: AppCoordinator
    public let domain: DomainModel
    public let plugin: String
    public let id: String
    public let box: NewSessionModel
    public private(set) var info: PluginGetResult?
    public private(set) var event: PluginEvent?
    public private(set) var earlier: [PluginEvent] = []
    public private(set) var gone = false
    public private(set) var failure: String?
    public private(set) var sending: Date?
    public private(set) var delivered: String?
    public private(set) var recipient: EventDestination.Choice?
    public var destination = EventDestination()
    private var request = UUID().uuidString.lowercased()
    private var receivedSuggestion = false

    public init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, id: String) {
        self.coordinator = coordinator
        self.domain = domain
        self.plugin = plugin
        self.id = id
        box = NewSessionModel(store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { _ in 0 })
        box.start(in: domain.id, prompt: "", files: [], launch: coordinator.inbox.eventLaunch[domain.id])
    }
    public var entry: InboxItem? {
        guard let key = event?.entry else { return nil }
        return coordinator.appStore.inboxItems.first { $0.id.domainID == domain.id && $0.id.entryID == key }
    }
    public var session: ScopedSessionID? {
        (delivered ?? event?.session).map { ScopedSessionID(domainID: domain.id, sessionID: $0) }
    }

    private func lookup(_ session: String?) async -> EventDestination.Choice? {
        guard let session else { return nil }
        return try? await coordinator.destinations(in: domain, kind: .session, session: session).items.first
    }

    public func read() async {
        failure = nil
        do {
            let details = try await coordinator.pluginDetails(plugin, in: domain)
            let page = try await coordinator.eventPage(.init(plugin: plugin, event: id, limit: 1), in: domain)
            guard let one = page.items.first else {
                gone = true
                return
            }
            var events: [PluginEvent] = []
            if let key = one.entry {
                var after: String?
                repeat {
                    let part = try await coordinator.eventPage(
                        .init(plugin: plugin, entry: key, after: after), in: domain)
                    events += part.items
                    after = part.next
                } while after != nil
            }
            let sorted = events.sorted { ($0.at.rawValue, $0.id) > ($1.at.rawValue, $1.id) }
            let current = sorted.first ?? one
            let previous = await lookup(page.previous)
            let recipient = await lookup(current.session)
            guard !Task.isCancelled else { return }
            info = details
            self.recipient = recipient
            event = current
            earlier = Array(sorted.dropFirst())
            if !receivedSuggestion {
                receivedSuggestion = true
                if let previous { destination.select(previous, for: .session) }
                if box.draftText.isEmpty {
                    box.draftText = details.manifest.events.first { $0.type == current.type }?.prompt ?? ""
                }
            }
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    public var target: PluginDeliverParams.Target? {
        switch destination.mode {
        case .session: return destination.session.map { .session($0.id) }
        case .topic: return destination.topic.map { .topic($0.id) }
        case .same: return nil
        case .newSession, .newTopic:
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

    public func send() async -> ScopedSessionID? {
        guard let event, let target, sending == nil else { return nil }
        #if DEBUG
            if let sample = coordinator.inbox.sampleEvents, let chosen = destination.selected {
                let id = chosen.lead ?? chosen.id
                let row = entry
                sample.deliver([event] + earlier, to: id, caption: box.draftText)
                delivered = id
                if let row { coordinator.inbox.sample?(row, .done) }
                recipient = await lookup(id)
                return session
            }
        #endif
        guard let client = coordinator.client(for: domain.id) else { return nil }
        sending = Date()
        failure = nil
        defer { sending = nil }
        do {
            let answer = try await client.call(
                CoveOps.pluginDeliver,
                .init(
                    requestID: request, events: [event.id] + earlier.map(\.id), text: box.draftText, target: target,
                    entry: event.entry, version: event.version))
            if destination.mode == .newSession || destination.mode == .newTopic,
                let launch = box.launchAction(own: false)
            {
                coordinator.inbox.eventLaunch[domain.id] = launch
                await coordinator.rememberLastAgent(launch.agent)
            }
            delivered = answer.session
        } catch CoveCallError.rpc(let rpc) where rpc.matches(.conflict) && rpc.rawData?["session"]?.stringValue != nil {
            delivered = rpc.rawData?["session"]?.stringValue
        } catch {
            if !InboxModel.decisionUncertain(error) { request = UUID().uuidString.lowercased() }
            failure = error.localizedDescription
            return nil
        }
        recipient = await lookup(delivered)
        return session
    }
}

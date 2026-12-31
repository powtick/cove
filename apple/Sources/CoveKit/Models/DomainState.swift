import AgentBridgeKit
import Foundation
import Observation

/// Observable state container for a single Cove domain (`@MainActor`).
///
/// Hydrates immediately from ``DomainCacheStore`` on cold launch, applies strongly typed
/// `_cove/changed` deltas as they arrive, and exposes derived domain status and tree entries
/// for SwiftUI views without blocking other domains.
@MainActor
@Observable
public final class DomainModel: Identifiable {
    public nonisolated let id: String

    private struct DeviceSummary: Equatable {
        let name: String
        let online: Bool
    }

    public var record: DomainRecord
    public private(set) var connectionState: DomainConnectionState = .disconnected {
        didSet {
            if connectionState == .connected {
                unreachableSince = nil
                hubAnnouncedRestart = false
            } else if oldValue == .connected {
                unreachableSince = now()
            }
            refreshErrorState()
        }
    }
    /// Since when the hub has been out of reach (nil while connected); a fresh launch counts from its start.
    public private(set) var unreachableSince: Date?
    /// The hub said it was restarting before this outage, so the bottom area waits longer (states.md §2);
    /// it holds for the whole outage, however the reconnect attempts fail, and clears once connected.
    public private(set) var hubAnnouncedRestart = false
    /// Since when each offline device has been offline; one already offline when first seen counts as long ago.
    public private(set) var deviceOfflineSince: [String: Date] = [:]
    /// The clock everything about this domain is timed by (injected; tests set it).
    let now: @Sendable () -> Date
    /// Watches are connection-scoped. Only visible pages keep a continuation.
    @ObservationIgnored var fileWatches: [String: AsyncStream<Void>.Continuation] = [:]
    @ObservationIgnored var copyObservers: [String: (SessionLaunchProgress.CreatingSession.Copy?) -> Void] = [:]
    public private(set) var hello: HelloResult?
    public private(set) var constants: SharedConstants = .defaults {
        didSet { refreshErrorState() }
    }
    public private(set) var domainInfo: Domain? {
        didSet { refreshErrorState() }
    }
    public private(set) var sessions: [String: CoveSession] = [:] {
        didSet { cachedPeers = nil }
    }

    @ObservationIgnored private var cachedPeers: SessionPeerIndex?
    var peers: SessionPeerIndex {
        if let cachedPeers { return cachedPeers }
        let index = SessionPeerIndex(sessions)
        cachedPeers = index
        return index
    }

    private(set) var deviceNames: [String: String] = [:]
    public private(set) var devices: [String: Device] = [:] {
        didSet {
            syncDeviceSummaries()
            refreshErrorState()
            agentSetups.settle(devices)
        }
    }
    public let agentSetups = AgentSetups()
    private var deviceSummaries: [String: DeviceSummary] = [:]
    public private(set) var hasError: Bool = false
    public private(set) var hosts: [String: HostInfo] = [:]
    @ObservationIgnored private var launchByHost: [String: [String: [SessionConfigOption]]] = [:]
    public private(set) var workspaces: [String: CoveWorkspace] = [:]
    public internal(set) var services: [String: Provider] = [:] {
        // A model edit upserts the same provider, including its unchanged version.
        didSet { registrationRevision &+= 1 }
    }
    var registrationRevision = 0
    var loadedModelsRevision: Int?
    public internal(set) var modelsByProvider: [String: [ProviderModel]] = [:]
    public private(set) var tasks: [String: CoveTask] = [:] {
        didSet { cachedTaskNames = nil }
    }
    public let plugins = DomainPlugins()
    /// Its topics by id, empty while the hub has the module off (docs/architecture/topics.md).
    public internal(set) var topics: [String: SessionTopic] = [:]
    var inboxTarget: Cursor?
    /// What waits for the user, put off or not, by id (docs/architecture/inbox.md).
    var inbox: [String: InboxEntry] = [:]
    @ObservationIgnored private var cachedTaskNames: [String: String]?
    var taskNames: [String: String] {
        if let cachedTaskNames { return cachedTaskNames }
        let names = tasks.mapValues(\.name)
        cachedTaskNames = names
        return names
    }
    public internal(set) var cursors: [TopicKey: Cursor] = [:]
    /// A credential is saved but could not be read this run: the domain stays, and pairing again replaces it.
    public var credentialUnreadable = false

    public init(record: DomainRecord, now: @escaping @Sendable () -> Date = { Date() }) {
        self.id = record.id
        self.record = record
        self.now = now
        self.unreachableSince = now()
    }

    public var isReachable: Bool {
        connectionState == .connected
    }

    /// Whether the hub has a module on, as its last hello said.
    public func hasModule(_ module: HubModule) -> Bool {
        hello?.modules.contains(module) == true
    }

    /// Whether any scheduled task in this domain has an unseen failure.
    public var hasTaskFailure: Bool {
        tasks.values.contains { $0.unseenFailure }
    }

    /// Projects this domain's cached/live sessions into ``SessionListEntry`` items.
    public var sessionListEntries: [SessionListEntry] { sessionListEntries(includingTurns: false) }

    public func sessionListEntries(includingTurns: Bool) -> [SessionListEntry] {
        let worktrees = Dictionary(grouping: worktreeListEntries, by: \.worktreeID)
        return sessions.values.map { session in
            let device = deviceSummaries[session.device]
            let matched = session.checkoutID.flatMap { checkoutID in
                worktrees[checkoutID]?.first { $0.deviceID == session.device }
            }
            return SessionListEntry(
                domainID: id,
                session: session,
                deviceName: device?.name ?? session.device,
                domainReachable: isReachable,
                deviceOnline: device?.online ?? true,
                matchedWorktree: matched, homeName: homeName(for: session), includingTurn: includingTurns
            )
        }
    }

    var hasWorktreeCursor: Bool { cursors[TopicKey(topic: .worktrees)] != nil }

    /// Projects this domain's cached/live worktrees into ``WorktreeListEntry`` items.
    public var worktreeListEntries: [WorktreeListEntry] {
        workspaces.values.filter { $0.homeTopic == nil }.flatMap { workspace in
            let deviceName = deviceSummaries[workspace.device]?.name ?? workspace.device
            return WorktreeListEntry.entries(
                domainID: id,
                workspace: workspace,
                deviceName: deviceName
            )
        }
    }

    /// Hydrates cached domain topics and cursors on cold start before network connects.
    public func hydrate(from partition: CachedDomainPartition) {
        cursors = partition.cursors

        if let rawDomain = partition.topicValues[TopicKey(topic: .domain)],
            let decoded = try? rawDomain.decode(as: Domain.self),
            decoded.hubID == record.id, Fingerprint(parsing: decoded.fingerprint) == record.fingerprint
        {
            domainInfo = decoded
            // A fresh pairing can be newer than the cached address list.
            if record.preferredAddress == nil { syncRecord(from: decoded) }
        }

        sessions = decodeItems(partition.topicItems[TopicKey(topic: .sessions)] ?? [])
        devices = decodeItems(partition.topicItems[TopicKey(topic: .devices)] ?? [])
        workspaces = decodeItems(partition.topicItems[TopicKey(topic: .worktrees)] ?? [])
        services = decodeItems(partition.topicItems[TopicKey(topic: .services)] ?? [])
        let models = (try? partition.topicValues[TopicKey(topic: .services)]?.decode(as: [ProviderModel].self)) ?? []
        modelsByProvider = Dictionary(grouping: models.filter { services[$0.provider] != nil }, by: \.provider)
        tasks = decodeItems(partition.topicItems[TopicKey(topic: .tasks)] ?? [])
        plugins.items = decodeItems(partition.topicItems[TopicKey(topic: .plugins)] ?? [])
        topics = decodeItems(partition.topicItems[TopicKey(topic: .sessionTopics)] ?? [])
        inbox = decodeItems(partition.topicItems[TopicKey(topic: .inbox)] ?? [])
    }

    /// Replaces the session list from a fresh `_cove/session/list` response.
    public func replaceSessions(_ items: [CoveSession], cursor: Cursor?) {
        sessions = Dictionary(items.map { ($0.summary.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor {
            cursors[TopicKey(topic: .sessions)] = cursor
        }
    }

    /// Replaces the device list from a fresh `_cove/device/list` response.
    public func replaceDevices(_ items: [Device], cursor: Cursor?) {
        devices = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor {
            cursors[TopicKey(topic: .devices)] = cursor
        }
    }

    /// Upserts one updated device snapshot immediately after a mutating RPC (`device/rename`).
    public func upsertDevice(_ device: Device) {
        devices[device.id] = device
    }

    /// Upserts one newly registered workspace immediately after `_cove/repo/add`.
    public func upsertWorkspace(_ workspace: CoveWorkspace) {
        workspaces[workspace.id] = workspace
    }

    /// Removes a revoked client locally across devices while the `devices` topic push arrives.
    public func removeClient(clientID: String) {
        for (id, var device) in devices {
            let count = device.clients.count
            device.clients.removeAll { $0.id == clientID }
            if device.clients.count != count {
                devices[id] = device
            }
        }
    }

    /// Joins the node device to its ABP host in the snapshot or a live update.
    public func host(forDeviceID id: String) -> HostInfo? {
        guard let hostID = devices[id]?.node?.hostID else { return nil }
        return hosts[hostID]
    }

    /// Decode launch choices at most once per host snapshot, including agents without choices.
    func launchOptions(deviceID: String, agentID: String) -> [SessionConfigOption] {
        guard let host = host(forDeviceID: deviceID) else { return [] }
        let id = host.host.id
        if let options = launchByHost[id] { return options[agentID] ?? [] }
        let agents = SessionWorkspaceService.extractAgents(hostInfo: host, nodeAgents: [])
        let options = Dictionary(agents.map { ($0.id, $0.launchConfig) }, uniquingKeysWith: { first, _ in first })
        launchByHost[id] = options
        return options[agentID] ?? []
    }

    /// Replaces ABP host capability snapshots from a fresh `hosts/list` response.
    public func replaceHosts(_ items: [HostInfo]) {
        launchByHost.removeAll()
        hosts = Dictionary(items.map { ($0.host.id, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    /// Replaces the workspace/worktree list from a fresh `_cove/worktree/list` response.
    public func replaceWorkspaces(_ items: [CoveWorkspace], cursor: Cursor?) {
        workspaces = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor {
            cursors[TopicKey(topic: .worktrees)] = cursor
        }
    }

    /// Replaces domain details from a fresh `_cove/domain/get` response.
    public func replaceDomain(_ domain: Domain, cursor: Cursor?) {
        domainInfo = domain
        syncRecord(from: domain)
        if let cursor {
            cursors[TopicKey(topic: .domain)] = cursor
        }
    }

    /// Bridge the gap between a switch acknowledgement and its sessions delta without overwriting
    /// a newer selection from another client.
    func updatePendingSwitch(_ next: PendingSwitch?, replacing previous: PendingSwitch?, session: String) {
        guard sessions[session]?.pendingSwitch == previous else { return }
        sessions[session]?.pendingSwitch = next
    }

    /// Replaces the model service list from a fresh `_cove/provider/list` response.
    public func replaceServices(_ items: [Provider], cursor: Cursor?) {
        services = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        modelsByProvider = modelsByProvider.filter { services[$0.key] != nil }
        if let cursor {
            cursors[TopicKey(topic: .services)] = cursor
        }
    }

    /// Replaces the scheduled task list from a fresh `_cove/task/list` response.
    public func replaceTasks(_ items: [CoveTask], cursor: Cursor?) {
        tasks = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        if let cursor {
            cursors[TopicKey(topic: .tasks)] = cursor
        }
    }

    /// Drops local in-memory data and cursor for a single topic before a reset re-fetch.
    public func clearTopic(_ key: TopicKey) {
        cursors.removeValue(forKey: key)
        switch key.topic {
        case .sessions: sessions.removeAll()
        case .devices: devices.removeAll()
        case .worktrees: workspaces.removeAll()
        case .domain: domainInfo = nil
        case .services:
            services.removeAll()
            modelsByProvider.removeAll()
        case .tasks: tasks.removeAll()
        case .plugins: plugins.clear()
        case .sessionTopics: topics.removeAll()
        case .inbox: inbox.removeAll()
        case .deviceResources, .taskRuns, .pluginEvents:
            break
        }
    }

    /// Clears all cached topic data while preserving `record` metadata.
    public func clearCachedData() {
        hello = nil
        domainInfo = nil
        sessions.removeAll()
        devices.removeAll()
        hosts.removeAll()
        launchByHost.removeAll()
        workspaces.removeAll()
        services.removeAll()
        modelsByProvider.removeAll()
        tasks.removeAll()
        plugins.clear()
        plugins.libraries = nil
        topics.removeAll()
        inbox.removeAll()
        cursors.removeAll()
    }

    /// Applies an event emitted by ``DomainClient`` to this domain's observable state.
    public func apply(_ event: DomainClientEvent) {
        switch event {
        case .stateChanged(let state):
            connectionState = state
            if state != .connected {
                inboxTarget = nil
                finishFileWatches()
            }

        case .preferredAddress(let address, let pin):
            if record.fingerprint == pin { record.remember(address) }
        case .connected(let result):
            hello = result
            constants = result.constants.resolvingNotificationDefaults
            record.name = result.hub.name
            record.clientID = result.client.id
            record.deviceID = result.client.device

        case .topicWatchAcknowledged(let acks, let resets):
            let resetSet = Set(resets)
            for ack in acks {
                let key = TopicKey(watchResult: ack)
                if key.topic == .inbox { inboxTarget = resetSet.contains(key) ? nil : ack.cursor }
                guard !resetSet.contains(key) else { continue }
                if !key.topic.supportsReplay || cursors[key] == nil {
                    // Only initialize cursor on fresh watches; replay watches keep their prior cursor
                    // so post-reply `_cove/changed` frames advance it naturally.
                    cursors[key] = ack.cursor
                }
            }

        case .topicChanged(let change):
            apply(change)

        case .topicNeedsReset(let key):
            // Preserve the cache, but don't raise cards from it until the replacement is live.
            if key.topic == .inbox { inboxTarget = nil }

        case .hostChanged(let host):
            launchByHost[host.host.id] = nil
            hosts[host.host.id] = host

        case .closing(let reason, _):
            if reason == .hubRestarting { hubAnnouncedRestart = true }

        case .fsChanged(let event):
            fileWatches[event.watch]?.yield(())
        case .agentLoginHinted(let params):
            agentSetups.hinted(params)
        case .extensionNotification(let method, let params):
            let progress = CoveNotifications.sessionLaunchProgress
            guard method == progress.name, let params, let step = try? progress.decodeParams(params) else { break }
            switch step {
            case .creatingSession(let stage): copyObservers[stage.requestID]?(stage.copy)
            case .startingAgent(let stage): copyObservers[stage.requestID]?(nil)
            default: break
            }
        case .abpEvent:
            break
        }
    }

    /// Applies a validated typed `_cove/changed` update directly to in-memory collections.
    public func apply(_ change: ChangedParams) {
        if let key = change.topicKey, let cursor = change.cursor {
            cursors[key] = cursor
        }

        switch change {
        case .sessions(let payload):
            for item in payload.upserts ?? [] {
                sessions[item.summary.id] = item
            }
            for removedID in payload.removes ?? [] {
                sessions.removeValue(forKey: removedID)
            }

        case .devices(let payload):
            for item in payload.upserts ?? [] {
                devices[item.id] = item
            }
            for removedID in payload.removes ?? [] {
                devices.removeValue(forKey: removedID)
            }

        case .deviceResources(let payload):
            for (deviceID, resources) in payload.value {
                devices[deviceID]?.resources = resources
            }

        case .domain(let payload):
            domainInfo = payload.value
            syncRecord(from: payload.value)

        case .worktrees(let payload):
            for item in payload.upserts ?? [] {
                workspaces[item.id] = item
            }
            for removedID in payload.removes ?? [] {
                workspaces.removeValue(forKey: removedID)
            }

        case .services(let payload):
            for item in payload.upserts ?? [] {
                services[item.id] = item
            }
            for removedID in payload.removes ?? [] {
                services.removeValue(forKey: removedID)
                modelsByProvider.removeValue(forKey: removedID)
            }

        case .tasks(let payload):
            for item in payload.upserts ?? [] {
                tasks[item.id] = item
            }
            for removedID in payload.removes ?? [] {
                tasks.removeValue(forKey: removedID)
            }

        case .plugins(let payload): plugins.apply(upserts: payload.upserts, removes: payload.removes)
        case .sessionTopics(let payload):
            for item in payload.upserts ?? [] { topics[item.id] = item }
            for removedID in payload.removes ?? [] { topics.removeValue(forKey: removedID) }
        case .inbox(let payload): apply(inbox: payload.upserts, removes: payload.removes)
        case .taskRuns, .pluginEvents, .unknown:
            break
        }
    }

    private func syncDeviceSummaries() {
        var next: [String: DeviceSummary] = [:]
        next.reserveCapacity(devices.count)
        var offlineSince: [String: Date] = [:]
        for (id, device) in devices {
            next[id] = DeviceSummary(name: device.name, online: device.nodeOnline)
            guard !device.nodeOnline else { continue }
            offlineSince[id] = deviceOfflineSince[id] ?? (deviceSummaries[id]?.online == true ? now() : .distantPast)
        }
        if offlineSince != deviceOfflineSince {
            deviceOfflineSince = offlineSince
        }
        if next != deviceSummaries {
            deviceSummaries = next
            deviceNames = next.mapValues(\.name)
        }
    }

    private func refreshErrorState() {
        let next = ResourceMetrics.domainHasError(
            reachable: isReachable,
            domainUnavailable: isUnavailable,
            domain: domainInfo,
            devices: Array(devices.values),
            constants: constants
        )
        if next != hasError {
            hasError = next
        }
    }

    private func syncRecord(from domain: Domain) {
        guard domain.hubID == record.id else { return }
        if !domain.name.isEmpty { record.name = domain.name }
        record.replaceAddresses(domain.addrs, relayAddr: domain.relayAddr)
    }

    private func decodeItems<T: Decodable>(_ items: [CachedTopicItem]) -> [String: T] {
        var result: [String: T] = [:]
        result.reserveCapacity(items.count)
        for item in items {
            if let decoded = try? item.payload.decode(as: T.self) {
                result[item.itemID] = decoded
            }
        }
        return result
    }
}

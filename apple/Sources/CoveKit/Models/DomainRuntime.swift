import AgentBridgeKit
import Foundation

@MainActor
private final class WeakRuntimeBox {
    weak var runtime: DomainRuntime?
}

/// Coordinates a domain's live ``DomainClient``, observable ``DomainModel``, persisted
/// ``DomainStore``, offline ``DomainCacheStore``, and per-domain ``LocalConfigStore``.
///
/// Handles `_cove/watch` resets and sequence gaps by keeping existing cached items visible until
/// fresh list pages arrive, atomically replacing memory + cache, draining wire-buffered deltas
/// through ``DomainClient/completeTopicReset(baseline:for:)``, and retrying transient refetch errors
/// with backoff while connected.
@MainActor
public final class DomainRuntime {
    public let model: DomainModel
    public let client: DomainClient

    private let domainStore: DomainStore
    let cache: (any DomainCacheStore)?
    let profileTransfer: FileTransferClient?
    var profileRead: Task<Void, Never>?
    private let backoff: BackoffPolicy
    private let jitterSource: DomainClient.JitterSource
    private let sleepMs: DomainClient.SleepFunction
    let refetchTimeoutMs: Int
    private let onEvent: (@MainActor @Sendable (DomainClientEvent) -> Void)?

    private var drainingTopics: Set<TopicKey> = []
    private var pendingLiveDuringDrain: [TopicKey: [ChangedParams]] = [:]
    private var refetchTasks: [TopicKey: Task<Void, Never>] = [:]
    private var refetchRetryTasks: [TopicKey: Task<Void, Never>] = [:]
    private var refetchRetryAttempts: [TopicKey: Int] = [:]
    private var refetchEpochs: [TopicKey: UInt64] = [:]
    /// The closing event and the state it turns into both report a revocation; its cleanup runs once.
    private var credentialRevokedCleanedUp = false

    public init(
        model: DomainModel,
        credential: DomainCredential?,
        domainStore: DomainStore,
        cache: (any DomainCacheStore)? = nil,
        clientVersion: String,
        supportedAPIVersions: [Int] = CoveKit.supportedCoveAPIVersions,
        transport: any WebSocketTransport,
        httpTransport: (any HTTPTransport)? = nil,
        backoff: BackoffPolicy = BackoffPolicy(),
        liveness: ConnectionLivenessPolicy = ConnectionLivenessPolicy(),
        jitterSource: @escaping DomainClient.JitterSource = { 0.0 },
        sleepMs: @escaping DomainClient.SleepFunction = { ms in
            try await Task.sleep(nanoseconds: UInt64(max(0, ms)) * 1_000_000)
        },
        nowMs: @escaping DomainClient.ClockFunction = DomainClient.defaultNowMs,
        refetchTimeoutMs: Int = 30_000,
        onEvent: (@MainActor @Sendable (DomainClientEvent) -> Void)? = nil
    ) {
        let box = WeakRuntimeBox()
        self.model = model
        self.domainStore = domainStore
        self.cache = cache
        self.profileTransfer = httpTransport.map { FileTransferClient(transport: $0) }
        self.backoff = backoff
        self.jitterSource = jitterSource
        self.sleepMs = sleepMs
        self.refetchTimeoutMs = refetchTimeoutMs
        self.onEvent = onEvent
        self.client = DomainClient(
            domain: model.record,
            credential: credential,
            clientVersion: clientVersion,
            supportedAPIVersions: supportedAPIVersions,
            transport: transport,
            httpTransport: httpTransport,
            backoff: backoff,
            liveness: liveness,
            jitterSource: jitterSource,
            sleepMs: sleepMs,
            nowMs: nowMs,
            onEvent: { event in
                await Self.dispatch(event, via: box)
            }
        )
        box.runtime = self
    }

    /// Processes a single event emitted by ``DomainClient``.
    public func handle(_ event: DomainClientEvent) async {
        switch event {
        case .stateChanged(let state):
            model.apply(.stateChanged(state))
            if state != .connected {
                cancelAllRefetches()
            }
            if state == .credentialRevoked {
                await applyCredentialRevokedCleanup()
            }

        case .preferredAddress(let address, let pin):
            model.apply(event)
            try? await domainStore.remember(address, domainID: model.id, fingerprint: pin)

        case .connected(let hello):
            model.apply(.connected(hello))
            if let updated = try? await domainStore.updateClientIdentity(
                domainID: model.id,
                clientID: hello.client.id,
                deviceID: hello.client.device
            ) {
                model.record = updated
            }

        case .closing(let reason, let disposition):
            model.apply(.closing(reason, disposition: disposition))
            await applyClosingCleanup(disposition)

        case .topicWatchAcknowledged(let acks, let resets):
            model.apply(.topicWatchAcknowledged(acks: acks, resets: resets))
            for key in resets {
                startRefetch(for: key)
            }

        case .topicNeedsReset(let key):
            model.apply(.topicNeedsReset(key))
            startRefetch(for: key)

        case .topicChanged(let change):
            if let key = change.topicKey, drainingTopics.contains(key) {
                pendingLiveDuringDrain[key, default: []].append(change)
                return
            }
            await applyAndPersist(change)

        case .fsChanged, .agentLoginHinted, .hostChanged, .abpEvent, .extensionNotification:
            model.apply(event)
        }
        onEvent?(event)
    }

    /// Triggers an asynchronous snapshot re-fetch for a topic while keeping existing cached/in-memory
    /// items intact until replacement succeeds (`design/modules.md` §4–§5, `docs/architecture/api.md` §4.1).
    public func startRefetch(for key: TopicKey) {
        startRefetch(for: key, resetAttempts: true)
    }

    private func startRefetch(for key: TopicKey, resetAttempts: Bool) {
        refetchTasks[key]?.cancel()
        refetchRetryTasks[key]?.cancel()
        refetchRetryTasks.removeValue(forKey: key)
        drainingTopics.remove(key)
        pendingLiveDuringDrain.removeValue(forKey: key)
        if resetAttempts {
            refetchRetryAttempts[key] = 0
        }
        let nextEpoch = (refetchEpochs[key] ?? 0) &+ 1
        refetchEpochs[key] = nextEpoch
        refetchTasks[key] = Task { [weak self] in
            await self?.performRefetch(for: key, epoch: nextEpoch)
        }
    }

    /// Awaits all currently running active topic re-fetches (not pending backoff retry timers).
    public func waitForPendingRefetches() async {
        while !refetchTasks.isEmpty {
            let tasks = Array(refetchTasks.values)
            for task in tasks {
                await task.value
            }
        }
    }

    /// Cancels all in-flight re-fetches and retry timers while leaving cached model state untouched.
    public func cancelAllRefetches() {
        profileRead?.cancel()
        profileRead = nil
        for task in refetchTasks.values {
            task.cancel()
        }
        for task in refetchRetryTasks.values {
            task.cancel()
        }
        refetchTasks.removeAll()
        refetchRetryTasks.removeAll()
        refetchRetryAttempts.removeAll()
        drainingTopics.removeAll()
        pendingLiveDuringDrain.removeAll()
    }

    // MARK: Private Cleanup

    private static func dispatch(_ event: DomainClientEvent, via box: WeakRuntimeBox) async {
        await box.runtime?.handle(event)
    }

    private func applyClosingCleanup(_ disposition: ClosingDisposition) async {
        switch disposition {
        case .removeDomain:
            await applyCredentialRevokedCleanup()
        case .reconnect:
            break
        }
    }

    /// Removes every local trace of this client's pairing; the coordinator drops the domain from its list.
    private func applyCredentialRevokedCleanup() async {
        guard !credentialRevokedCleanedUp else { return }
        credentialRevokedCleanedUp = true
        try? await domainStore.applyCredentialRevoked(domainID: model.id)
        await client.updateCredential(nil)
        cancelAllRefetches()
        model.clearCachedData()
        await client.resetSessionAndWatchState()
    }

    private func applyAndPersist(_ change: ChangedParams) async {
        model.apply(change)
        if case .domain(let payload) = change {
            refreshProfile()
            await syncHubMetadata(payload.value)
        }
        if let cache {
            try? await model.persist(change, to: cache)
        }
    }

    func syncHubMetadata(_ domain: Domain) async {
        guard domain.hubID == model.id else { return }
        await client.updateDomain(model.record)
        _ = try? await domainStore.updateHubMetadata(
            domainID: model.id,
            name: domain.name,
            addresses: domain.addrs
        )
    }

    // MARK: Private Refetch

    private func performRefetch(for key: TopicKey, epoch: UInt64) async {
        defer {
            if refetchEpochs[key] == epoch {
                refetchTasks.removeValue(forKey: key)
            }
        }

        do {
            let baselineCursor = try await fetchAndReplaceTopic(key)
            guard !Task.isCancelled, refetchEpochs[key] == epoch else { return }

            guard let baselineCursor else {
                refetchRetryAttempts[key] = 0
                return
            }

            // Hold live `.topicChanged` events in order while draining wire-buffered deltas.
            drainingTopics.insert(key)
            pendingLiveDuringDrain[key] = []
            let completion = await client.completeTopicReset(baseline: baselineCursor, for: key)

            guard !Task.isCancelled, refetchEpochs[key] == epoch else { return }

            switch completion {
            case .retryRequired:
                drainingTopics.remove(key)
                pendingLiveDuringDrain.removeValue(forKey: key)
                if model.connectionState == .connected {
                    scheduleRefetchRetry(for: key, epoch: epoch)
                }

            case .completed(let drained, _):
                for change in drained {
                    guard !Task.isCancelled, refetchEpochs[key] == epoch else { return }
                    await applyAndPersist(change)
                }
                while let nextLive = popPendingLiveChange(for: key) {
                    guard !Task.isCancelled, refetchEpochs[key] == epoch else { return }
                    await applyAndPersist(nextLive)
                }
                if refetchEpochs[key] == epoch {
                    drainingTopics.remove(key)
                    pendingLiveDuringDrain.removeValue(forKey: key)
                    refetchRetryAttempts[key] = 0
                }
            }
        } catch {
            guard refetchEpochs[key] == epoch else { return }
            drainingTopics.remove(key)
            pendingLiveDuringDrain.removeValue(forKey: key)
            // Keep stale model & cache intact and `needsReset == true` on the watch tracker.
            // If still connected (e.g. transient RPC error or timeout), retry with backoff;
            // if disconnected, the next reconnect's `_cove/watch` triggers a fresh reset.
            if !Task.isCancelled, model.connectionState == .connected {
                scheduleRefetchRetry(for: key, epoch: epoch)
            }
        }
    }

    private func scheduleRefetchRetry(for key: TopicKey, epoch: UInt64) {
        let attempt = (refetchRetryAttempts[key] ?? 0) + 1
        refetchRetryAttempts[key] = attempt
        let delay = backoff.delayMs(attempt: attempt, jitterFactor: jitterSource())
        let sleepFn = sleepMs
        refetchRetryTasks[key]?.cancel()
        refetchRetryTasks[key] = Task { [weak self] in
            do {
                try await sleepFn(delay)
            } catch {
                return
            }
            guard !Task.isCancelled, let self else { return }
            guard self.refetchEpochs[key] == epoch, self.model.connectionState == .connected else { return }
            self.startRefetch(for: key, resetAttempts: false)
        }
    }

    private func popPendingLiveChange(for key: TopicKey) -> ChangedParams? {
        guard var queue = pendingLiveDuringDrain[key], !queue.isEmpty else { return nil }
        let next = queue.removeFirst()
        pendingLiveDuringDrain[key] = queue
        return next
    }
}

import Foundation
import Observation

#if canImport(UIKit)
    import UIKit
#endif

/// Top-level `@MainActor` coordinator owning ``AppStore``, persisted ``DomainStore``,
/// offline ``DomainCacheStore``, ``LocalConfigStore``, live ``DomainRuntime`` instances,
/// and open ``SessionDetailModel`` controllers.
///
/// Keeps all networking, persistence, and `AgentBridgeKit` integration inside `CoveKit`
/// so `apple/App/` remains strictly presentation-only (code rule C11).
@MainActor
@Observable
public final class AppCoordinator {
    public let appStore: AppStore
    public let configStore: LocalConfigStore
    public let domainStore: DomainStore
    public let appUpdate: AppUpdate

    public private(set) var preferences: LocalPreferences = LocalPreferences()
    /// This device's order and pins of the session list (design/components.md §1 “Order and pins”).
    public private(set) var navigationLayout = NavigationLayout()
    /// The last write of ``navigationLayout``, the next one waiting for it.
    @ObservationIgnored private(set) var navigationWrite: Task<Void, Never>?
    public private(set) var isBootstrapped = false
    /// A pairing sheet is asked for from a domain notice; `RootView` presents it and clears it.
    public var wantsPairing = false
    /// Settings → About is asked for from an “App update required” action; `RootView` opens it and clears it.
    public var wantsAppUpdate = false
    public var retainedEndedSessions: Set<ScopedSessionID> = []
    public var unknownRequest: UnknownRequestNotice?
    public var notifyPrefsByDomain: [String: NotifyPrefs] = [:]
    /// The logos on hand, by domain (`AppCoordinator+Logos`).
    internal var domainLogos: [String: DomainLogo] = [:]
    @ObservationIgnored internal var loadingLogos: Set<String> = []
    internal let logoStore: DomainLogoStore
    @ObservationIgnored public var isAppActive = true
    @ObservationIgnored public var onLocalSendNotice: (@MainActor (LocalSendNotice) -> Void)?
    @ObservationIgnored public var onWithdrawLocalSendNotices: (@MainActor ([String]) -> Void)?
    @ObservationIgnored internal var activeLocalSendNotices: [ScopedSessionID: Set<String>] = [:]
    internal var liveResourceDomainIDs = Set<String>()
    public var deviceResourcesLive: Bool { !liveResourceDomainIDs.isEmpty }
    public var lastActionError: String?
    /// What could not be done to an automation, or to all of a domain's, by its key.
    var automationFailures: [String: SessionFailure] = [:]
    #if canImport(CryptoKit)
        @ObservationIgnored var pushRegistrations: [String: PushRegistration] = [:]
    #endif
    @ObservationIgnored internal var closingSessions: Set<ScopedSessionID> = []
    @ObservationIgnored internal var newSessionModel: NewSessionModel?

    public var appVersion: String { clientVersion }

    private let cache: (any DomainCacheStore)?
    private let wsTransport: any WebSocketTransport
    internal let httpTransport: (any HTTPTransport)?
    internal let fileTransferClient: FileTransferClient?
    internal let clientVersion: String
    private let localDeviceLabel: String
    internal let clientInfo: CoveClientInfo

    internal var runtimes: [String: DomainRuntime] = [:]
    @ObservationIgnored private var readingPositions: [ScopedSessionID: SessionReadingPosition] = [:]
    @ObservationIgnored private var shownAnswers: [ScopedSessionID: String] = [:]
    @ObservationIgnored internal var openSessions: [ScopedSessionID: SessionDetailModel] = [:]
    /// The topics read and subscribed to in each domain.
    private var bootstrappedTopics: [String: Set<CoveTopic>] = [:]
    private var startRequested = false

    public init(
        appStore: AppStore = AppStore(),
        credentialStore: any CredentialStore,
        cache: (any DomainCacheStore)? = nil,
        configStore: LocalConfigStore = LocalConfigStore(),
        wsTransport: any WebSocketTransport,
        httpTransport: (any HTTPTransport)? = nil,
        clientVersion: String = "0.1.0",
        localDeviceLabel: String = "iPhone",
        distribution: AppDistribution? = nil,
        logoDirectory: URL? = nil
    ) {
        self.logoStore = DomainLogoStore(directory: logoDirectory)
        self.appStore = appStore
        self.cache = cache
        self.configStore = configStore
        self.domainStore = DomainStore(credentials: credentialStore, cache: cache, configStore: configStore)
        self.appUpdate = AppUpdate(installedVersion: clientVersion, distribution: distribution)
        self.wsTransport = wsTransport
        self.httpTransport = httpTransport
        self.fileTransferClient = httpTransport.map { FileTransferClient(transport: $0) }
        self.clientVersion = clientVersion
        self.localDeviceLabel = localDeviceLabel
        self.clientInfo = Self.makeClientInfo(version: clientVersion, deviceName: localDeviceLabel)
    }

    /// Builds the `ClientInfo` sent on `POST /auth/pair` (`api.md` §5.1). iOS sends no hardware id.
    private static func makeClientInfo(version: String, deviceName: String) -> CoveClientInfo {
        #if canImport(UIKit)
            let platform: CoveClientInfo.Platform =
                UIDevice.current.userInterfaceIdiom == .pad ? .ipados : .ios
        #else
            let platform: CoveClientInfo.Platform = .ios
        #endif
        let os = ProcessInfo.processInfo.operatingSystemVersion
        return CoveClientInfo(
            kind: .ios,
            appVersion: version,
            deviceName: deviceName,
            platform: platform,
            osVersion: "\(os.majorVersion).\(os.minorVersion)"
        )
    }

    #if canImport(Security) && canImport(CryptoKit)
        /// Creates the default production iOS coordinator backed by Keychain, SQLite cache, and pinned URLSession.
        public static func makeLive(clientVersion: String? = nil, localDeviceLabel: String = "iPhone")
            -> AppCoordinator
        {
            let resolvedVersion =
                clientVersion
                ?? (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
                ?? "0.1.0"
            let config = LocalConfigStore()
            let keychain = KeychainCredentialStore()
            var sqliteCache: (any DomainCacheStore)?
            var logos: URL?
            #if canImport(SQLite3)
                if let dir = try? SQLiteDomainCacheStore.defaultCacheDirectory() {
                    logos = dir.appendingPathComponent("logos", isDirectory: true)
                    let dbURL = dir.appendingPathComponent("domains.sqlite")
                    sqliteCache = try? SQLiteDomainCacheStore(fileURL: dbURL)
                }
            #endif
            let http = URLSessionHTTPTransport()
            let ws = URLSessionWebSocketTransport()
            return AppCoordinator(
                credentialStore: keychain,
                cache: sqliteCache,
                configStore: config,
                wsTransport: ws,
                httpTransport: http,
                clientVersion: resolvedVersion,
                localDeviceLabel: localDeviceLabel,
                distribution: AppDistribution.current(),
                logoDirectory: logos
            )
        }
    #endif

    /// Loads persisted preferences, domains, and offline caches, then starts live hub connections. Only after the
    /// saved domains are in place does `isBootstrapped` turn true, so a launch link is routed with them loaded.
    public func start() async {
        guard !startRequested else { return }
        startRequested = true

        preferences = await configStore.load()
        navigationLayout = await configStore.loadNavigation()
        let selection = preferences.selectedDomainID

        if let devConfig = DevBootstrapConfig.fromEnvironment() {
            await seedDevDomainIfNeeded(devConfig)
        }

        let savedDomains = (try? await domainStore.domains()) ?? []
        for record in savedDomains {
            do {
                let credential = try await domainStore.credential(for: record.id)
                // Share an existing push key on first launch after upgrade, even while offline.
                if credential != nil { _ = try? await domainStore.pushKey(domainID: record.id) }
                await attachDomain(record, credential: credential)
            } catch {
                // The Keychain could not be read (another machine, a reset one): keep the domain, connect nothing,
                // and let the user pair again. A revoked pairing is a different event and still removes it.
                await attachDomain(record, credential: nil, connect: false)
                appStore.domain(id: record.id)?.credentialUnreadable = true
            }
        }
        if let selection { appStore.select(selection) }
        appStore.setScope(preferences.domainFilter)
        await persistSelection()
        isBootstrapped = true
    }

    /// Asks `RootView` to present the pairing sheet (a domain notice's Pair Again).
    public func requestPairing() {
        wantsPairing = true
    }

    /// Asks `RootView` to open Settings → About (an “App update required” action).
    public func requestAppUpdate() {
        wantsAppUpdate = true
    }

    /// Connects or re-attaches a domain record with its bearer credential and hydrates its cache.
    public func attachDomain(_ record: DomainRecord, credential: DomainCredential?, connect: Bool = true) async {
        let model = appStore.domain(id: record.id) ?? DomainModel(record: record)
        model.record = record
        appStore.upsert(model)

        if let cache, let partition = try? await cache.loadPartition(hubID: record.id) {
            model.hydrate(from: partition)
        }

        let runtime = DomainRuntime(
            model: model,
            credential: credential,
            domainStore: domainStore,
            cache: cache,
            clientVersion: clientVersion,
            transport: wsTransport,
            httpTransport: httpTransport,
            onEvent: { [weak self] event in
                self?.handleDomainEvent(domainID: record.id, event: event)
            }
        )
        runtimes[record.id] = runtime

        for (topicKey, cursor) in model.cursors where topicKey.topic.supportsReplay {
            await runtime.client.updateTopicCursor(cursor, for: topicKey)
        }
        if connect { await runtime.client.start() }
    }

    /// Retries connecting a domain immediately (e.g. from the unreachable-hub banner).
    public func retryDomain(id domainID: String) async {
        guard let runtime = runtimes[domainID], appStore.domain(id: domainID)?.credentialUnreadable != true else {
            return
        }
        await runtime.client.start()
    }

    /// Resumes every attached domain when the app becomes active, probing connected sockets and
    /// immediately redialing domains that are disconnected or backing off.
    public func resumeOnForeground() async {
        let clients = runtimes.compactMap { id, runtime -> DomainClient? in
            guard appStore.domain(id: id)?.credentialUnreadable != true else { return nil }
            return runtime.client
        }
        await withTaskGroup(of: Void.self) { group in
            for client in clients {
                group.addTask { await client.resumeOnForeground() }
            }
        }
    }

    /// Returns the live ``DomainClient`` for a domain, if attached.
    public func client(for domainID: String) -> DomainClient? {
        runtimes[domainID]?.client
    }

    /// Returns (creating if needed) the ``SessionDetailModel`` for an open session.
    public func detailModel(for scopedID: ScopedSessionID) -> SessionDetailModel? {
        if let existing = openSessions[scopedID] { return existing }
        guard let runtime = runtimes[scopedID.domainID] else { return nil }
        let model = SessionDetailModel(
            scopedID: scopedID, client: runtime.client, domainModel: runtime.model,
            fileTransfer: fileTransferClient, localDeviceLabel: localDeviceLabel)
        model.modelMenu.coordinator = self
        model.onLocalSendFailed = { [weak self, weak model] inputID, reason in
            guard let self, let model else { return }
            self.notifyLocalSendFailure(
                for: scopedID,
                inputID: inputID,
                title: model.header.displayTitle,
                device: model.header.deviceName,
                agent: model.header.agentID.isEmpty ? nil : model.header.agentID,
                body: reason
            )
        }
        model.onLocalSendCleared = { [weak self] inputID in
            self?.withdrawLocalSendNotice(for: scopedID, inputID: inputID)
        }
        model.draftText = preferences.drafts[scopedID.storageKey] ?? ""
        model.readingPosition = readingPositions.removeValue(forKey: scopedID)
        model.shownAnswer = shownAnswers.removeValue(forKey: scopedID)
        openSessions[scopedID] = model
        return model
    }

    /// Releases a session detail model once dismissed and clears in-place archive retention.
    public func releaseDetailModel(for scopedID: ScopedSessionID) async {
        retainedEndedSessions.remove(scopedID)
        if let model = openSessions.removeValue(forKey: scopedID) {
            readingPositions[scopedID] = model.readingPosition
            shownAnswers[scopedID] = model.shownAnswer
            async let unsubscribe: Void = model.unsubscribe()
            await persistDraft(model.draftText, key: scopedID.storageKey)
            await unsubscribe
        }
    }

    /// Menu selections take effect on the main actor before their disk write. A draft or
    /// settings save already in flight can return a snapshot from before the last tap.
    func applySavedPreferences(_ stored: LocalPreferences) {
        var updated = stored
        updated.lastModels = preferences.lastModels
        if preferences != updated { preferences = updated }
    }

    func rememberModel(_ item: ModelSelection, for agent: String) {
        guard preferences.lastModels?[agent] != item else { return }
        preferences.recordModel(item, for: agent)
        Task {
            guard preferences.lastModels?[agent] == item else { return }
            _ = await configStore.update { $0.recordModel(item, for: agent) }
        }
    }

    /// Persists a draft string (per session or `"new"` for the new-session composer).
    public func persistDraft(_ text: String, key: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let draft = trimmed.isEmpty ? nil : text
        guard preferences.drafts[key] != draft else { return }
        applySavedPreferences(await configStore.update { $0.drafts[key] = draft })
    }

    /// Makes the app work in a domain (the one of a session, task or device just opened): only where the general New
    /// Session and a new task go change; every domain stays connected and listed.
    public func selectDomain(_ domainID: String) async {
        guard appStore.domain(id: domainID) != nil else { return }
        if appStore.selectedDomainID != domainID {
            appStore.select(domainID)
            selectionDidChange()
        }
        await persistSelection()
    }

    private func selectionDidChange() {
        lastActionError = nil
        if let draft = newSessionModel, !draft.isCreating { draft.open(from: .home) }
    }

    private func persistSelection() async {
        let selected = appStore.selectedDomainID
        guard preferences.selectedDomainID != selected else { return }
        preferences.selectedDomainID = selected
        applySavedPreferences(await configStore.update { $0.selectedDomainID = selected })
    }

    /// Takes a new order or pin at once (inside the caller's animation) and keeps it on this device, writes in order.
    public func setNavigationLayout(_ layout: NavigationLayout) {
        guard layout != navigationLayout else { return }
        navigationLayout = layout
        navigationWrite = Task { [configStore, previous = navigationWrite] in
            await previous?.value
            await configStore.saveNavigation(layout)
        }
    }

    /// Remembers the agent a new session started with: the new-session page's next default.
    public func rememberLastAgent(_ agent: String) async {
        applySavedPreferences(await configStore.update { $0.lastAgent = agent })
    }

    /// Updates and persists the local appearance preference (`system`, `light`, or `dark`).
    public func setAppearance(_ appearance: AppearancePreference) async {
        applySavedPreferences(await configStore.update { $0.appearance = appearance })
    }

    /// Whether any joined domain has a device or hub error (`design/modules.md` §1, §4).
    public var hasDeviceModuleError: Bool {
        appStore.domains.contains(where: \.hasError)
    }

    // MARK: Private Event Routing & Initial Topic Bootstrap

    private func handleDomainEvent(domainID: String, event: DomainClientEvent) {
        switch event {
        case .stateChanged(.credentialRevoked), .closing(.credentialRevoked, _):
            Task { [weak self] in
                await self?.dropRevokedDomain(id: domainID)
            }
        case .stateChanged(.clientOutdated):
            appUpdate.setOutdated(true, for: domainID)
            Task { [weak self] in
                await self?.refreshAppUpdate(for: domainID)
            }
        case .stateChanged(.hubOutdated):
            appUpdate.setOutdated(false, for: domainID)
        default:
            break
        }
        if case .connected = event {
            appUpdate.setOutdated(false, for: domainID)
            Task { [weak self] in
                await self?.bootstrapTopicsIfNeeded(domainID: domainID)
            }
            Task { [weak self] in
                await self?.refreshAppUpdate(for: domainID)
            }
        }
        if case .topicChanged(.sessions(let payload)) = event {
            // Retain an ended session in place while the user is actively viewing it.
            if let active = appStore.activeSessionID, active.domainID == domainID {
                if let updated = payload.upserts?.first(where: { $0.summary.id == active.sessionID }),
                    updated.archivedAt != nil
                {
                    retainedEndedSessions.insert(active)
                }
            }
        }
        for (scopedID, detail) in openSessions where scopedID.domainID == domainID {
            Task { await detail.handleEvent(event) }
        }
    }

    /// Drops a domain whose pairing the hub revoked (`design/modules.md` §5); its runtime has already cleared the
    /// stored record, credential and cache.
    private func dropRevokedDomain(id domainID: String) async {
        guard runtimes[domainID] != nil || appStore.domain(id: domainID) != nil else { return }
        // Its runtime has already cleared the stored record, credential and cache as it was revoked.
        await discardDomain(id: domainID) {}
    }

    /// Removes every live trace of a domain on this client: the connection first, then `removal` (its stored
    /// record, credential and cache), then the preferences and list entries that named it.
    func discardDomain(id domainID: String, removal: () async -> Void) async {
        if let runtime = runtimes.removeValue(forKey: domainID) {
            runtime.cancelAllRefetches()
            await runtime.client.disconnect()
        }
        bootstrappedTopics.removeValue(forKey: domainID)
        liveResourceDomainIDs.remove(domainID)
        notifyPrefsByDomain.removeValue(forKey: domainID)
        domainLogos.removeValue(forKey: domainID)
        await logoStore.clear(domainID: domainID)
        withdrawLocalSendNotices(forDomain: domainID)
        appUpdate.remove(domainID: domainID)
        #if canImport(CryptoKit)
            pushRegistrations.removeValue(forKey: domainID)
        #endif

        readingPositions = readingPositions.filter { $0.key.domainID != domainID }
        shownAnswers = shownAnswers.filter { $0.key.domainID != domainID }
        let affectedSessions = openSessions.keys.filter { $0.domainID == domainID }
        for scopedID in affectedSessions {
            openSessions.removeValue(forKey: scopedID)
        }
        retainedEndedSessions = retainedEndedSessions.filter { $0.domainID != domainID }
        if unknownRequest?.domainID == domainID {
            unknownRequest = nil
        }

        await removal()
        applySavedPreferences(await configStore.load())
        let wasSelected = appStore.selectedDomainID == domainID
        appStore.removeDomain(id: domainID)
        if wasSelected { selectionDidChange() }
        await persistSelection()
    }

    private func bootstrapTopicsIfNeeded(domainID: String) async {
        guard let runtime = runtimes[domainID] else { return }
        // A cached cursor can replay deltas, but each new connection also confirms the full address list.
        runtime.startRefetch(for: TopicKey(topic: .domain))
        // The hub refuses a whole subscription for one topic it does not have. A module can be switched on later: its
        // topics are new on the connection that says so.
        let topics = [CoveTopic.domain, .devices, .worktrees, .sessions, .services, .tasks, .plugins, .deviceResources]
            .filter { $0.module.map(runtime.model.hasModule) ?? true }
        let known = bootstrappedTopics[domainID] ?? []
        bootstrappedTopics[domainID] = Set(topics)
        let new = topics.filter { !known.contains($0) }.map { TopicKey(topic: $0) }
        if !new.isEmpty {
            for key in new
            where key.topic != .domain && key.topic != .deviceResources && runtime.model.cursors[key] == nil {
                runtime.startRefetch(for: key)
            }
            await runtime.waitForPendingRefetches()
            await runtime.client.watch(
                new.map { key in
                    key.topic == .deviceResources
                        ? (key: key, after: nil, live: liveResourceDomainIDs.contains(domainID))
                        : (key: key, after: runtime.model.cursors[key], live: nil)
                })
        }
        if let hosts = try? await runtime.client.listHosts() {
            runtime.model.replaceHosts(hosts)
        }
        if runtime.model.hasModule(.push) {
            _ = try? await loadNotifyPrefs(domainID: domainID)
        }
    }

    private func seedDevDomainIfNeeded(_ config: DevBootstrapConfig) async {
        guard case .valid(let target) = ConnectLink.parse(config.connectLink),
            let fingerprint = Fingerprint(strictBase64: target.fingerprint)
        else {
            return
        }
        let record = DomainRecord(
            id: target.hubID,
            name: config.domainName,
            addresses: target.addrs,
            fingerprint: fingerprint
        )
        try? await domainStore.upsert(record, credential: DomainCredential(token: config.bearerToken))
    }
}

import AgentBridgeKit
import Foundation
import Observation

/// Why something asked of a plugin or a library did not work. `details` is what the hub said, for the disclosure only.
public struct PluginFailure: Error, Hashable, Sendable {
    public enum Reason: Sendable {
        case hubUnreachable, notRunning, noAnswer, cannotStart, nameTaken, badSettings, changedElsewhere
        /// A repository that can't be read, and one without a plugin Cove can use.
        case badAddress, noRepository, unsupportedSite, tooLarge, repositoryUnreachable, noPlugin, badManifest
        case other
    }

    public let reason: Reason
    public let details: String

    init(_ error: any Error) {
        switch error {
        case CoveCallError.rpc(let rpc):
            let why = rpc.rawData?["reason"]?.stringValue
            details = [rpc.name, rpc.rawData?["field"]?.stringValue, why].compactMap(\.self).joined(separator: " · ")
            reason = Self.reason(rpc, why)
        case CoveCallError.notConnected, CoveCallError.disconnected, CoveCallError.timedOut:
            reason = .hubUnreachable
            details = ""
        default:
            reason = .other
            details = ""
        }
    }

    private static func reason(_ rpc: CoveRPCError, _ why: String?) -> Reason {
        switch rpc.name {
        case CoveErrorName.pluginNotRunning.rawValue: .notRunning
        case CoveErrorName.pluginTimeout.rawValue: .noAnswer
        case CoveErrorName.pluginFailed.rawValue: .cannotStart
        case CoveErrorName.nameTaken.rawValue: .nameTaken
        case CoveErrorName.invalidSettings.rawValue: .badSettings
        case CoveErrorName.conflict.rawValue: .changedElsewhere
        case CoveErrorName.pluginInvalid.rawValue: why == "missing" ? .noPlugin : .badManifest
        case CoveErrorName.libraryUnreachable.rawValue:
            switch why {
            case "bad_address": .badAddress
            case "not_found": .noRepository
            case "unsupported": .unsupportedSite
            case "too_large": .tooLarge
            case "network": .repositoryUnreachable
            default: .other
            }
        default: .other
        }
    }
}

/// A request the hub works on for minutes, longer than a phone stays connected once another app is in front: a lost
/// answer is asked for again under the same request id, which starts nothing twice.
@MainActor
enum LongPluginRequest {
    /// How many pauses in a row the connection may stay away.
    static let reconnects = 30

    /// `attempts`: how many pauses the hub may still be at it. `again`: it was sent before, so the hub answers at once.
    static func follow<Answer: Sendable>(
        attempts: Int, pause: () async throws -> Void, send: (_ again: Bool) async throws -> Answer
    ) async throws -> Answer {
        var (left, away) = (attempts, 0)
        // Before it was sent once, no connection is simply a failure.
        var sent = false
        var overdue = false
        while true {
            do {
                return try await send(sent)
            } catch CoveCallError.rpc(let rpc) where left > 0 && rpc.matches(.requestInProgress) {
                left -= 1
                away = 0
                overdue = false
            } catch CoveCallError.timedOut where !overdue {
                // The time runs on while the phone sleeps: the answer may long be there.
                overdue = true
            } catch CoveCallError.disconnected where away < reconnects {
                away += 1
            } catch CoveCallError.notConnected where sent && away < reconnects {
                away += 1
            }
            sent = true
            try await pause()
        }
    }
}

extension AppCoordinator {
    /// Whether a plugin of any joined domain needs a person (`design/modules.md` §1), whatever the filter shows.
    public var hasPluginProblem: Bool {
        appStore.domains.contains {
            $0.isReachable && !$0.isUnavailable && $0.hasModule(.plugins) && $0.plugins.needsAttention
        }
    }

    private func pluginCall<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>, _ params: Params, in domain: DomainModel
    ) async throws(PluginFailure) -> Result {
        do { return try await sendPluginCall(method, params, in: domain) } catch { throw PluginFailure(error) }
    }

    private func sendPluginCall<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>, _ params: Params, timeoutMs: Int? = nil, in domain: DomainModel
    ) async throws -> Result {
        guard domain.isReachable, let runtime = runtimes[domain.id], runtime.model === domain else {
            throw CoveCallError.notConnected
        }
        return try await runtime.client.call(method, params, timeoutMs: timeoutMs)
    }

    /// How long to wait for what became of a request the hub already has.
    private static let askAgainTimeoutMs = 30_000

    /// For the requests with an id: see ``LongPluginRequest``.
    func longPluginCall<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>, _ params: Params, in domain: DomainModel,
        pause: () async throws -> Void = { try await Task.sleep(for: .seconds(1)) }
    ) async throws(PluginFailure) -> Result {
        do {
            return try await LongPluginRequest.follow(attempts: method.timeoutMs / 1000, pause: pause) { again in
                try await self.sendPluginCall(
                    method, params, timeoutMs: again ? Self.askAgainTimeoutMs : nil, in: domain)
            }
        } catch { throw PluginFailure(error) }
    }

    /// What only a plugin's own page needs of it: its manifest and its settings.
    public func pluginDetails(_ plugin: String, account: String? = nil, in domain: DomainModel)
        async throws(PluginFailure) -> PluginGetResult
    {
        #if DEBUG
            if let sample = inbox.sampleEvents, sample.info.plugin.id == plugin { return sample.info }
        #endif
        return try await pluginCall(CoveOps.pluginGet, PluginGetParams(plugin: plugin, account: account), in: domain)
    }

    /// A plugin's picture (PNG). The id is the picture's hash, so it is read once.
    public func pluginIcon(_ icon: String, in domain: DomainModel) async -> Data? {
        if let known = domain.plugins.icons[icon] { return known }
        let result = try? await pluginCall(CoveOps.pluginIcon, PluginIconParams(icon: icon), in: domain)
        guard let png = result.flatMap({ Data(base64Encoded: $0.png) }) else { return nil }
        domain.plugins.icons[icon] = png
        return png
    }

    /// The picture if it was read before, to be drawn at once.
    public func knownPluginIcon(_ icon: String, in domain: DomainModel) -> Data? { domain.plugins.icons[icon] }

    public func restartPlugin(_ plugin: String, account: String? = nil, in domain: DomainModel)
        async throws(PluginFailure)
    {
        let result = try await pluginCall(
            CoveOps.pluginRestart, PluginRestartParams(plugin: plugin, account: account), in: domain)
        domain.plugins.accept(result.plugin)
    }

    /// Turns a plugin off or on, or gives it other settings. `version`: the plugin's as it was shown.
    public func updatePlugin(
        _ plugin: String, account: String? = nil, version: Int, settings: JSONObject? = nil, enabled: Bool? = nil,
        in domain: DomainModel
    ) async throws(PluginFailure) {
        let params = PluginUpdateParams(
            plugin: plugin, account: account, version: version, settings: settings, enabled: enabled)
        domain.plugins.accept(try await pluginCall(CoveOps.pluginUpdate, params, in: domain).plugin)
    }

    /// The choices of one setting, asked of the plugin.
    func pluginOptions(_ plugin: String, account: String? = nil, key: String, in domain: DomainModel)
        async throws(PluginFailure)
        -> [PluginOption]
    {
        let params = PluginConfigOptionsParams(plugin: plugin, account: account, key: key)
        return try await pluginCall(CoveOps.pluginConfigOptions, params, in: domain).options
    }

    public func signOutOfPlugin(
        _ plugin: String, account: String? = nil, withData: Bool = false, in domain: DomainModel
    ) async throws(PluginFailure) {
        let result = try await pluginCall(
            CoveOps.pluginSignOut,
            PluginSignOutParams(plugin: plugin, account: account, deleteData: withData ? true : nil), in: domain)
        domain.plugins.accept(result.plugin)
    }

    /// Its sign-in, settings and events go with it. What it saved for itself stays, unless `withData`.
    public func removePlugin(_ plugin: String, withData: Bool = false, in domain: DomainModel)
        async throws(PluginFailure)
    {
        let params = PluginRemoveParams(plugin: plugin, deleteData: withData ? true : nil)
        _ = try await pluginCall(CoveOps.pluginRemove, params, in: domain)
        domain.plugins.apply(upserts: nil, removes: [plugin])
    }

    /// Starts signing in. The steps come with the plugin and are the same on every client.
    public func startPluginLogin(_ plugin: String, account: String? = nil, add: Bool = false, in domain: DomainModel)
        async throws(PluginFailure)
    {
        #if DEBUG
            if add, let sample = inbox.sampleEvents, sample.info.plugin.id == plugin {
                sample.add(in: domain)
                return
            }
        #endif
        let result = try await pluginCall(
            CoveOps.pluginLoginStart, PluginLoginStartParams(plugin: plugin, account: account, add: add ? true : nil),
            in: domain)
        domain.plugins.accept(result.plugin)
    }

    public func answerPluginLogin(
        _ login: PluginLogin, of plugin: String, values: [String: String], in domain: DomainModel
    ) async throws(PluginFailure) {
        let params = PluginLoginAnswerParams(plugin: plugin, login: login.id, turn: login.turn, values: values)
        _ = try await pluginCall(CoveOps.pluginLoginAnswer, params, in: domain)
    }

    public func cancelPluginLogin(
        _ login: PluginLogin, of plugin: String, in domain: DomainModel
    ) async throws(PluginFailure) {
        let params = PluginLoginCancelParams(plugin: plugin, login: login.id)
        _ = try await pluginCall(CoveOps.pluginLoginCancel, params, in: domain)
    }

    public func pluginLogs(_ plugin: String, in domain: DomainModel) async throws(PluginFailure) -> [PluginLogsResult
        .Line]
    {
        #if DEBUG
            if let sample = inbox.sampleEvents, sample.info.plugin.id == plugin {
                return sample.info.plugin.availableAccounts.map {
                    .init(at: "2027-01-01T09:12:33.123Z", text: "started", account: $0.name)
                }
            }
        #endif
        return try await pluginCall(CoveOps.pluginLogs, .init(plugin: plugin), in: domain).lines
    }
    public func tryPluginTool(
        _ plugin: String, account: String?, tool: String, arguments: JSONObject, in domain: DomainModel
    ) async throws(PluginFailure) -> PluginToolResult {
        #if DEBUG
            if let sample = inbox.sampleEvents, sample.info.plugin.id == plugin {
                return .init(content: [.text(account ?? plugin)])
            }
        #endif
        let params = PluginCallToolParams(
            requestID: UUIDv7.generate(), plugin: plugin, account: account, tool: tool, arguments: arguments)
        return try await pluginCall(CoveOps.pluginCallTool, params, in: domain)
    }

    // MARK: Libraries and installing

    /// A library read longer ago than this is read again when the page opens.
    private static let libraryKeeps: TimeInterval = 10 * 60

    /// The libraries of a domain as the hub has them, then once more after those not looked at for a while.
    public func readPluginLibraries(in domain: DomainModel) async throws(PluginFailure) {
        try await listPluginLibraries(in: domain)
        let old = (domain.plugins.libraries ?? []).filter { library in
            TimeFormatter.parseISO8601(library.checkedAt.rawValue).map { -$0.timeIntervalSinceNow > Self.libraryKeeps }
                ?? false
        }
        guard !old.isEmpty else { return }
        await withTaskGroup { group in
            for library in old {
                // A repository out of reach just now only means no news of updates.
                group.addTask { try? await self.refreshPluginLibrary(library.id, in: domain) }
            }
        }
        try await listPluginLibraries(in: domain)
    }

    private func listPluginLibraries(in domain: DomainModel) async throws(PluginFailure) {
        var libraries: [PluginLibrary] = []
        var after: String?
        repeat {
            let page = try await pluginCall(
                CoveOps.pluginLibraryList, PluginLibraryListParams(after: after), in: domain)
            libraries += page.items
            after = page.next
        } while after != nil
        domain.plugins.replace(libraries: libraries)
    }

    /// Adds a public repository by its address: a library, or one plugin.
    public func addPluginLibrary(_ url: String, in domain: DomainModel) async throws(PluginFailure) -> PluginLibrary {
        let params = PluginLibraryAddParams(requestID: UUIDv7.generate(), url: url)
        let library = try await longPluginCall(CoveOps.pluginLibraryAdd, params, in: domain).library
        domain.plugins.accept(library)
        return library
    }

    /// Reads a library's repository again.
    public func refreshPluginLibrary(_ library: String, in domain: DomainModel) async throws(PluginFailure) {
        let params = PluginLibraryRefreshParams(library: library)
        domain.plugins.accept(try await pluginCall(CoveOps.pluginLibraryRefresh, params, in: domain).library)
    }

    /// Its installed plugins stay, without updates.
    public func removePluginLibrary(_ library: String, in domain: DomainModel) async throws(PluginFailure) {
        let params = PluginLibraryRemoveParams(library: library)
        _ = try await pluginCall(CoveOps.pluginLibraryRemove, params, in: domain)
        domain.plugins.libraries?.removeAll { $0.id == library }
    }

    /// Installs a plugin and starts it. `key`: its short name, by default the plugin's id.
    public func installPlugin(
        _ offered: OfferedPlugin, key: String? = nil, in domain: DomainModel
    ) async throws(PluginFailure) -> Plugin {
        domain.plugins.installing.insert(offered.source)
        defer { domain.plugins.installing.remove(offered.source) }
        let params = PluginInstallParams(requestID: UUIDv7.generate(), source: offered.source, key: key)
        let plugin = try await longPluginCall(CoveOps.pluginInstall, params, in: domain).plugin
        domain.plugins.accept(plugin)
        return plugin
    }

    /// Updates a plugin to the offered version, unless that one asks for more than the one installed: then what it adds
    /// comes back, to be said before ``upgradePlugin(_:to:in:)``.
    public func startUpgrade(
        of plugin: String, to offered: OfferedPlugin, in domain: DomainModel
    ) async throws(PluginFailure) -> PluginAdditions? {
        let before = try await pluginDetails(plugin, in: domain).manifest
        if let additions = PluginAdditions(from: before, to: offered.offer.manifest) { return additions }
        try await upgradePlugin(plugin, to: offered, in: domain)
        return nil
    }

    /// Runs the offered version in the installed one's place. If it does not start, the one before goes on.
    public func upgradePlugin(
        _ plugin: String, to offered: OfferedPlugin, in domain: DomainModel
    ) async throws(PluginFailure) {
        domain.plugins.upgrading.insert(plugin)
        defer { domain.plugins.upgrading.remove(plugin) }
        let params = PluginUpgradeParams(requestID: UUIDv7.generate(), plugin: plugin, source: offered.source)
        domain.plugins.accept(try await longPluginCall(CoveOps.pluginUpgrade, params, in: domain).plugin)
    }

    public func sendTestEvent(_ plugin: String, account: String? = nil, type: String, in domain: DomainModel)
        async throws(PluginFailure)
    {
        #if DEBUG
            if let sample = inbox.sampleEvents {
                sample.test(in: domain)
                return
            }
        #endif
        _ = try await pluginCall(
            CoveOps.pluginSendTest, .init(plugin: plugin, account: account, type: type), in: domain)
    }

    public func setEventInbox(_ plugin: String, version: Int, rule: PluginUpdateParams.Inbox, in domain: DomainModel)
        async throws(PluginFailure)
    {
        #if DEBUG
            if let sample = inbox.sampleEvents {
                sample.save(rule, in: domain)
                return
            }
        #endif
        let params = PluginUpdateParams(plugin: plugin, version: version, inbox: rule)
        domain.plugins.accept(try await pluginCall(CoveOps.pluginUpdate, params, in: domain).plugin)
    }

    fileprivate func pluginEvents(
        _ plugin: String, account: String?, type: String, after: String?, in domain: DomainModel
    ) async throws(PluginFailure) -> PluginEventsResult {
        do {
            return try await eventPage(
                .init(plugin: plugin, account: account, type: type, withSources: after == nil, after: after, limit: 10),
                in: domain)
        } catch { throw PluginFailure(error) }
    }
}

extension PluginLogsResult.Line {
    public var clock: String { TimeFormatter.clockTime(iso: at) }
}

/// The events of one kind a plugin received, newest first, read as the list is scrolled. Read only.
@MainActor
@Observable
public final class PluginEventFeed {
    public private(set) var sources: [PluginAccount] = []
    public private(set) var items: [PluginEvent] = []
    public private(set) var isLoaded = false
    public private(set) var failure: PluginFailure?
    public private(set) var account: String?
    private var next: String?
    private var loading = false
    private var request = 0
    // An arrival may refresh the feed before the selected account's first page has arrived.
    private var requestedAccount: String?
    private var retry: (account: String?, after: String?)?
    private var version: Int?
    private let read: (_ account: String?, _ after: String?) async throws(PluginFailure) -> PluginEventsResult

    public convenience init(
        coordinator: AppCoordinator, domain: DomainModel, plugin: String, type: String
    ) {
        self.init { [weak coordinator, weak domain] (account, after) async throws(PluginFailure) in
            guard let coordinator, let domain else { throw PluginFailure(CoveCallError.notConnected) }
            return try await coordinator.pluginEvents(plugin, account: account, type: type, after: after, in: domain)
        }
    }

    init(read: @escaping (_ account: String?, _ after: String?) async throws(PluginFailure) -> PluginEventsResult) {
        self.read = read
    }

    public func resume(version: Int?, accounts: [String]) async {
        if let requestedAccount, accounts.count < 2 || !accounts.contains(requestedAccount) {
            await filter(nil)
        } else if !isLoaded || self.version != version {
            await reload()
        }
        if failure == nil { self.version = version }
    }

    /// A new choice supersedes a pending read. Commit the choice and its first page together.
    public func filter(_ id: String?) async { await load(account: id, after: nil) }

    public func reload() async { await filter(requestedAccount) }

    public func again() async {
        if let retry { await load(account: retry.account, after: retry.after) }
    }

    public func reached(_ event: PluginEvent) async {
        guard !loading, failure == nil, event.id == items.last?.id, let next else { return }
        await load(account: account, after: next)
    }

    private func load(account: String?, after: String?) async {
        request += 1
        let ticket = request
        requestedAccount = account
        loading = true
        defer { if ticket == request { loading = false } }
        do {
            let page = try await read(account, after)
            guard ticket == request else { return }
            if after == nil { sources = page.sources ?? [] }
            items = after == nil ? page.items : items + page.items
            self.account = account
            next = page.next
            failure = nil
            retry = nil
            isLoaded = true
        } catch {
            guard ticket == request else { return }
            requestedAccount = self.account
            retry = (account, after)
            failure = error
        }
    }
}

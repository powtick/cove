import AgentBridgeKit
import Foundation
import Observation

/// Why something asked of a plugin did not work. `details` is what the hub said, for the disclosure only.
public struct PluginFailure: Error, Hashable, Sendable {
    public enum Reason: Sendable { case hubUnreachable, notRunning, noAnswer, other }

    public let reason: Reason
    public let details: String

    init(_ error: any Error) {
        switch error {
        case CoveCallError.rpc(let rpc):
            details = rpc.name ?? ""
            switch rpc.name {
            case CoveErrorName.pluginNotRunning.rawValue: reason = .notRunning
            case CoveErrorName.pluginTimeout.rawValue: reason = .noAnswer
            default: reason = .other
            }
        case CoveCallError.notConnected, CoveCallError.disconnected, CoveCallError.timedOut:
            reason = .hubUnreachable
            details = ""
        default:
            reason = .other
            details = ""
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
        do {
            guard domain.isReachable, let runtime = runtimes[domain.id], runtime.model === domain else {
                throw CoveCallError.notConnected
            }
            return try await runtime.client.call(method, params)
        } catch { throw PluginFailure(error) }
    }

    /// The kinds of events a plugin receives, as its manifest names them.
    public func pluginEventTypes(_ plugin: String, in domain: DomainModel) async throws(PluginFailure)
        -> [PluginEventType]
    {
        try await pluginCall(CoveOps.pluginGet, PluginGetParams(plugin: plugin), in: domain).manifest.events
    }

    /// A plugin's picture (PNG). The id is the picture's hash, so it is read once.
    public func pluginIcon(_ icon: String, in domain: DomainModel) async -> Data? {
        if let known = domain.plugins.icons[icon] { return known }
        let result = try? await pluginCall(CoveOps.pluginIcon, PluginIconParams(icon: icon), in: domain)
        guard let png = result.flatMap({ Data(base64Encoded: $0.png) }) else { return nil }
        domain.plugins.icons[icon] = png
        return png
    }

    public func restartPlugin(_ plugin: String, in domain: DomainModel) async throws(PluginFailure) {
        let result = try await pluginCall(CoveOps.pluginRestart, PluginRestartParams(plugin: plugin), in: domain)
        domain.plugins.accept(result.plugin)
    }

    /// Starts signing in. The steps come with the plugin and are the same on every client.
    public func startPluginLogin(_ plugin: String, in domain: DomainModel) async throws(PluginFailure) {
        let result = try await pluginCall(CoveOps.pluginLoginStart, PluginLoginStartParams(plugin: plugin), in: domain)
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

    fileprivate func pluginEvents(
        _ plugin: String, type: String, after: String?, in domain: DomainModel
    ) async throws(PluginFailure) -> PluginEventsResult {
        try await pluginCall(
            CoveOps.pluginEvents, PluginEventsParams(plugin: plugin, type: type, after: after, limit: 30), in: domain)
    }
}

/// The events of one kind a plugin received, newest first, read as the list is scrolled. Read only.
@MainActor
@Observable
public final class PluginEventFeed {
    public private(set) var items: [PluginEvent] = []
    public private(set) var isLoaded = false
    public private(set) var failure: PluginFailure?
    private var next: String?
    private var loading = false

    private let read: (_ after: String?) async throws(PluginFailure) -> PluginEventsResult

    public convenience init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, type: String) {
        self.init { (after) async throws(PluginFailure) in
            try await coordinator.pluginEvents(plugin, type: type, after: after, in: domain)
        }
    }

    init(read: @escaping (_ after: String?) async throws(PluginFailure) -> PluginEventsResult) {
        self.read = read
    }

    /// Reads the newest page; what was read before stays until it is there.
    public func reload() async { await load(after: nil) }

    /// Reads on when the last event read comes into view.
    public func reached(_ event: PluginEvent) async {
        guard event.id == items.last?.id, let next else { return }
        await load(after: next)
    }

    private func load(after: String?) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await read(after)
            items = after == nil ? page.items : items + page.items
            next = page.next
            failure = nil
            isLoaded = true
        } catch { failure = error }
    }
}

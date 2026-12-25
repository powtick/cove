import Foundation
import Observation

/// Model names are native values, including namespaces. Registration IDs never identify a menu item.
public struct ModelSelection: Codable, Hashable, Sendable {
    public let service: String?
    public let model: String
    public let effort: String?

    public init(service: String?, model: String, effort: String?) {
        self.service = service
        self.model = model
        self.effort = effort
    }

    func applying(to config: [String: String]? = nil) -> [String: String] {
        var result = config ?? [:]
        result["model"] = model
        result["effort"] = effort
        return result
    }
}

/// Re-read for a different device, agent, service change, reconnect, or subscription catalogue.
/// Resource samples and the agent's last checked timestamp do not invalidate the picker.
public struct ModelMenuTarget: Equatable, Sendable {
    let domainID: String
    let device: String
    let agent: String
    let revision: Int?
    let providers: [String]
    let signedOut: Bool
    let subscribedModels: [MenuModel]

    @MainActor
    init(domain: DomainModel, device: String, agent: String, needsLogin: Bool = false) {
        self.domainID = domain.id
        self.device = device
        self.agent = agent
        let probe = domain.devices[device]?.node?.agents.first { $0.agent == agent }
        revision = probe?.installed == false ? nil : domain.servicesRevision
        providers = domain.orderedProviders.filter { $0.agent == agent }.map(\.id)
        signedOut = needsLogin || probe?.login.state == .required || probe?.login.state == .expired
        subscribedModels = probe?.models ?? []
    }

    func sameScope(as other: ModelMenuTarget?) -> Bool {
        domainID == other?.domainID && device == other?.device && agent == other?.agent
    }
}

@MainActor @Observable
public final class ModelMenu {
    private var target: ModelMenuTarget?
    private var loaded: [ModelMenuResult] = []
    @ObservationIgnored private var source: DomainClient?
    private var generation = 0
    public private(set) var failed = false
    public private(set) var loading = false
    public var subscriptionEnabled: Bool { target?.signedOut != true }
    @ObservationIgnored weak var coordinator: AppCoordinator?
    public private(set) var selection: ModelSelection?

    public init() {}

    public func select(_ item: ModelSelection) {
        guard item.service != nil || subscriptionEnabled else { return }
        selection = item
        if let agent = target?.agent { remember(item, for: agent) }
    }

    func remember(_ item: ModelSelection, for agent: String) {
        coordinator?.rememberModel(item, for: agent)
    }

    func clearSelection() { selection = nil }

    func isCurrent(_ expected: ModelMenuTarget?) -> Bool {
        !loading && target == expected
    }

    public func retry() async {
        guard failed, !loading else { return }
        await load(target, client: source)
    }

    /// Only an explicit menu choice updates the preference. A temporary fallback on one
    /// device must not displace a preferred model available on another device.
    /// `saved`: what an automation runs with. It stands until another is picked here, whatever was picked elsewhere
    /// and whether or not a menu still has it.
    func launchSelection(
        for target: ModelMenuTarget?, fallback: ComposerConfig, saved: ModelSelection? = nil
    ) -> ModelSelection? {
        guard !failed, let target, target.sameScope(as: self.target), target.signedOut == self.target?.signedOut else {
            return nil
        }
        let groups = groups(fallback: fallback)
        let preferred =
            saved.map { selection ?? $0 } ?? coordinator?.preferences.lastModels?[target.agent] ?? selection
        if let preferred, let group = groups.first(where: { $0.provider == preferred.service }),
            let item = group.items.first(where: { $0.name == preferred.model })
        {
            let effort = preferred.effort.flatMap { item.efforts.contains($0) ? $0 : nil }
            return ModelSelection(
                service: group.provider, model: item.name, effort: effort ?? item.defaultEffort ?? item.efforts.first)
        }
        if let saved, selection == nil { return saved }
        guard let group = groups.first, let item = group.items.first else { return nil }
        return ModelSelection(
            service: group.provider, model: item.name, effort: item.defaultEffort ?? item.efforts.first)
    }

    public enum PickerState: Sendable { case loading, ready, unavailable }

    public func pickerState(fallback config: ComposerConfig) -> PickerState {
        if loading { return .loading }
        return failed || !groups(fallback: config).isEmpty ? .ready : .unavailable
    }

    public func groups(fallback: ComposerConfig) -> [ModelMenuResult] {
        let providers = loaded.filter { $0.provider != nil }
        guard subscriptionEnabled else { return providers }
        var items = loaded.first(where: { $0.provider == nil })?.items ?? []
        if items.isEmpty { items = target?.subscribedModels ?? [] }
        if items.isEmpty {
            items = (fallback.model?.choices ?? []).map { choice in
                MenuModel(
                    name: choice.value, efforts: fallback.effortValues, defaultEffort: nil, imageInput: true)
            }
        }
        guard !items.isEmpty else { return providers }
        return [ModelMenuResult(items: items, provider: nil, name: nil)] + providers
    }

    func supportsImages(_ choice: ModelSelection?, registrations: [String: [ProviderModel]] = [:]) -> Bool {
        guard let choice else { return true }
        if let item = item(for: choice) { return item.imageInput }
        if let service = choice.service {
            // The session may already be visible while its first menu request is in flight.
            return registrations[service]?.first { $0.name == choice.model }?.imageInput ?? true
        }
        return target?.subscribedModels.first { $0.name == choice.model }?.imageInput ?? true
    }

    func item(for choice: ModelSelection) -> MenuModel? {
        loaded.first { $0.provider == choice.service }?.items.first { $0.name == choice.model }
    }

    /// Keep the last usable groups while refreshing this target. A cancelled page or a late reply
    /// from another target cannot replace them.
    func load(_ next: ModelMenuTarget?, client: DomainClient?) async {
        generation &+= 1
        let current = generation
        if next?.sameScope(as: target) != true {
            loaded = []
            clearSelection()
        }
        target = next
        if let provider = selection?.service {
            if next?.providers.contains(provider) != true { clearSelection() }
        } else if next?.signedOut == true {
            clearSelection()
        }
        source = client
        failed = false
        loading = false
        guard let next, next.revision != nil, let client else { return }
        loading = true
        defer { if generation == current { loading = false } }
        // Groups are independent. Keep the subscription first and the provider registration
        // order even when later groups finish before the first group's last page.
        var providers = next.providers.map(Optional.some)
        if !next.signedOut { providers.insert(nil, at: 0) }
        var ordered = [ModelMenuResult?](repeating: nil, count: providers.count)
        var unavailable = Set<String?>()
        await withTaskGroup(of: (Int, Result<ModelMenuResult, any Error>).self) { tasks in
            for (index, id) in providers.enumerated() {
                tasks.addTask {
                    do {
                        let result = try await self.fetchGroup(
                            client: client, target: next, provider: id, generation: current)
                        return (index, .success(result))
                    } catch {
                        return (index, .failure(error))
                    }
                }
            }
            for await (index, result) in tasks {
                guard current == generation, !Task.isCancelled else {
                    tasks.cancelAll()
                    return
                }
                let id = providers[index]
                switch result {
                case .success(let group):
                    if !group.items.isEmpty { ordered[index] = group }
                case .failure(CoveCallError.rpc(let rpc))
                where id != nil && (rpc.matches(.serviceRemoved) || rpc.matches(.notFound)):
                    // A confirmed deletion must not bring back the old group on a partial refresh.
                    continue
                case .failure:
                    unavailable.insert(id)
                    ordered[index] = loaded.first { $0.provider == id }
                }
            }
        }
        guard current == generation, !Task.isCancelled else { return }
        let groups = ordered.compactMap { $0 }
        loaded = groups
        failed = !unavailable.isEmpty
        if let selection, !unavailable.contains(selection.service) {
            let item = item(for: selection)
            if (selection.service != nil || groups.contains { $0.provider == nil })
                && (item == nil || selection.effort.map { item?.efforts.contains($0) != true } == true)
            {
                clearSelection()
            }
        }
    }

    private func fetchGroup(
        client: DomainClient, target: ModelMenuTarget, provider: String?, generation current: Int
    ) async throws -> ModelMenuResult {
        var items: [MenuModel] = []
        var after: String?
        repeat {
            guard current == generation, !Task.isCancelled else { throw CancellationError() }
            let page = try await client.call(
                CoveOps.modelMenu,
                ModelMenuParams(device: target.device, agent: target.agent, provider: provider, after: after))
            try Task.checkCancellation()
            guard page.provider == provider else { throw ModelServiceIssue.changed }
            items.append(contentsOf: page.items)
            guard let token = page.next else {
                var seen = Set<String>()
                return ModelMenuResult(
                    items: items.filter { seen.insert($0.name).inserted }, provider: provider, name: page.name)
            }
            after = token
        } while true
    }
}

extension AppCoordinator {
    public func modelMenuTarget(device: NewSessionDeviceOption?, agent: NewSessionAgentOption?) -> ModelMenuTarget? {
        guard let device, let agent, !agent.isTerminalOnly, let domain = appStore.domain(id: device.domainID) else {
            return nil
        }
        return ModelMenuTarget(
            domain: domain, device: device.deviceID, agent: agent.id,
            needsLogin: agent.unavailableReasons.contains(AgentUnavailableReason.authRequired))
    }

    func loadModelMenu(_ menu: ModelMenu, target: ModelMenuTarget?) async {
        await menu.load(target, client: target.flatMap { client(for: $0.domainID) })
    }
}

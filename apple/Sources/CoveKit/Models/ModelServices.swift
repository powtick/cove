import AgentBridgeKit
import Foundation

/// The hub's native parser is authoritative, including on updates that reuse a stored credential.
/// Do not forward arbitrary RPC messages or error data: they may contain the submitted text.
public enum ModelServiceIssue: Error, Equatable, Sendable {
    case nameTaken, invalidConfig, invalidKey, changed, unavailable

    /// Editing a field cannot refresh the version held by the open form.
    public var afterFieldEdit: Self? {
        switch self {
        case .nameTaken, .invalidConfig, .invalidKey: nil
        case .changed, .unavailable: self
        }
    }

    init(_ error: any Error) {
        guard case CoveCallError.rpc(let rpc) = error else {
            self = .unavailable
            return
        }
        switch rpc.name {
        case CoveErrorName.nameTaken.rawValue: self = .nameTaken
        case CoveErrorName.invalidParams.rawValue: self = .invalidConfig
        case CoveErrorName.invalidSecret.rawValue: self = .invalidKey
        case CoveErrorName.conflict.rawValue, CoveErrorName.notFound.rawValue, CoveErrorName.serviceRemoved.rawValue:
            self = .changed
        default: self = .unavailable
        }
    }
}

extension DomainModel {
    public var orderedProviders: [Provider] {
        services.values.sorted { ($0.createdAt.rawValue, $0.id) < ($1.createdAt.rawValue, $1.id) }
    }

    public var servicesRevision: Int? { isReachable ? registrationRevision : nil }

    /// Only a complete, current model list can establish that deletion affects zero models.
    public func registeredModelCount(for provider: String) -> Int? {
        guard let servicesRevision, loadedModelsRevision == servicesRevision, services[provider] != nil else {
            return nil
        }
        return modelsByProvider[provider]?.count ?? 0
    }

    func accept(_ provider: Provider) {
        guard (services[provider.id]?.version ?? 0) <= provider.version else { return }
        services[provider.id] = provider
    }

    func accept(_ model: ProviderModel) {
        guard services[model.provider] != nil else { return }
        var models = modelsByProvider[model.provider] ?? []
        if let index = models.firstIndex(where: { $0.id == model.id }) {
            guard models[index].version <= model.version else { return }
            models[index] = model
        } else {
            models.append(model)
        }
        modelsByProvider[model.provider] = models
        registrationRevision &+= 1
    }
}

extension AppCoordinator {
    private func modelRuntime(_ domain: DomainModel) throws -> DomainRuntime {
        guard domain.isReachable, let runtime = runtimes[domain.id], runtime.model === domain else {
            throw CoveCallError.notConnected
        }
        return runtime
    }

    /// model/list is paged across the entire domain. Only commit a complete result from the same
    /// services revision. Cached rows are sanitized hub records, never editable drafts.
    public func loadRegisteredModels(in domain: DomainModel) async throws {
        let runtime = try modelRuntime(domain)
        let revision = domain.registrationRevision
        domain.loadedModelsRevision = nil
        var models: [ProviderModel] = []
        var after: String?
        repeat {
            let page = try await runtime.client.call(CoveOps.modelList, ModelListParams(after: after))
            try Task.checkCancellation()
            guard domain.servicesRevision == revision, runtimes[domain.id] === runtime else { return }
            models.append(contentsOf: page.items.filter { domain.services[$0.provider] != nil })
            after = page.next
        } while after != nil
        domain.modelsByProvider = Dictionary(grouping: models, by: \.provider)
        domain.loadedModelsRevision = revision
        if let cache = runtime.cache, let payload = try? JSONValue(encoding: models) {
            try? await cache.saveTopicValue(payload, for: TopicKey(topic: .services), hubID: domain.id)
        }
    }

    public func saveProvider(_ draft: ProviderDraft, in domain: DomainModel) async throws(ModelServiceIssue) {
        guard draft.canSave(in: domain.orderedProviders) else { throw .invalidConfig }
        do {
            let client = try modelRuntime(domain).client
            let result: ProviderCreateResult
            if let original = draft.original {
                result = try await client.call(
                    CoveOps.providerUpdate,
                    ProviderUpdateParams(
                        name: draft.trimmedName, configText: draft.config, apiKey: draft.apiKey,
                        provider: original.id, version: original.version))
            } else {
                result = try await client.call(
                    CoveOps.providerCreate,
                    ProviderCreateParams(
                        name: draft.trimmedName, configText: draft.config, apiKey: draft.apiKey,
                        requestID: UUIDv7.generate(), agent: draft.agent))
            }
            domain.accept(result.provider)
        } catch { throw ModelServiceIssue(error) }
    }

    public func saveModel(_ draft: ModelDraft, in domain: DomainModel) async throws(ModelServiceIssue) {
        let provider = draft.provider.id
        guard draft.canSave(in: domain.modelsByProvider[provider] ?? []), let context = draft.contextWindow else {
            throw .invalidConfig
        }
        do {
            let client = try modelRuntime(domain).client
            let result: ModelCreateResult
            if let original = draft.original {
                result = try await client.call(
                    CoveOps.modelUpdate,
                    ModelUpdateParams(
                        name: draft.name, contextWindow: context, efforts: draft.efforts,
                        defaultEffort: Patch(draft.defaultEffort), imageInput: draft.imageInput, other: draft.other,
                        model: original.id, version: original.version))
            } else {
                result = try await client.call(
                    CoveOps.modelCreate,
                    ModelCreateParams(
                        name: draft.name, contextWindow: context, efforts: draft.efforts,
                        defaultEffort: draft.defaultEffort,
                        imageInput: draft.imageInput, other: draft.other.isEmpty ? nil : draft.other,
                        requestID: UUIDv7.generate(), provider: provider))
            }
            domain.accept(result.model)
        } catch { throw ModelServiceIssue(error) }
    }

    public func removeProvider(_ provider: Provider, in domain: DomainModel) async throws(ModelServiceIssue) {
        do {
            let client = try modelRuntime(domain).client
            _ = try await client.call(CoveOps.providerRemove, ProviderRemoveParams(provider: provider.id))
            domain.services[provider.id] = nil
            domain.modelsByProvider[provider.id] = nil
        } catch { throw ModelServiceIssue(error) }
    }

    public func removeModel(_ model: ProviderModel, in domain: DomainModel) async throws(ModelServiceIssue) {
        do {
            let client = try modelRuntime(domain).client
            _ = try await client.call(CoveOps.modelRemove, ModelRemoveParams(model: model.id))
            domain.modelsByProvider[model.provider]?.removeAll { $0.id == model.id }
            domain.registrationRevision &+= 1
        } catch { throw ModelServiceIssue(error) }
    }
}

import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Provider and model registration")
struct ModelRegistrationTests {
    private let provider = Provider(
        id: "p", name: "Gateway", agent: ProviderExamples.agent, configText: "ANTHROPIC_BASE_URL=https://example.org",
        keyLast4: "abcd", createdAt: Timestamp(rawValue: "2026-12-10T00:00:00Z"), version: 3)
    private let model = ProviderModel(
        name: "org/demo-latest", contextWindow: 4096, efforts: ["high"], defaultEffort: "high", imageInput: true,
        other: ProviderExamples.envOther, id: "m", provider: "p", version: 5)

    @Test func agentBrandChangesDisplayOnly() {
        let option = NewSessionAgentOption(id: "agy", name: "agy")
        #expect(option.name == "Antigravity")
        #expect(option.id == "agy")
        #expect(AgentDisplay.name(for: option.id) == option.name)
        #expect(AgentDisplay.name(for: "custom", reported: "My Agent") == "My Agent")
        #expect(AgentDisplay.name(for: "custom") == "custom")
    }

    @Test func modelIDsAndContextWindowBoundaries() {
        var draft = ModelDraft(provider: provider)
        draft.name = "Org/team_v1.2:beta@tag[1M]"
        #expect(draft.validName)
        for invalid in ["", "/demo", "team/foo\n", "has space", "café"] {
            draft.name = invalid
            #expect(!draft.validName)
        }
        let maximum = RegistrationRules.contextWindowMax
        draft.context = String(maximum)
        #expect(draft.contextWindow == maximum)
        draft.context = String(maximum + 1)
        #expect(draft.contextWindow == nil)
    }

    @Test func changingAgentClearsCredentialsAndScopesDuplicates() throws {
        var draft = ProviderDraft()
        draft.name = " Gateway "
        draft.config = ProviderExamples.env
        #expect(draft.nameTaken(in: [provider]))
        #expect(!draft.canSave(in: [provider]))
        let other = try #require(ProviderForms.agents.first { RegistrationFormat(agent: $0) == .toml })
        draft.selectAgent(other)
        #expect(draft.config.isEmpty && !draft.canSave(in: [provider]))
        draft.config = ProviderExamples.toml
        #expect(draft.canSave(in: [provider]) && draft.apiKey == nil)
        draft.key = "dummy"
        draft.selectAgent(provider.agent)
        #expect(draft.key.isEmpty && draft.config.isEmpty)
        var edit = ProviderDraft(editing: provider)
        edit.selectAgent(other)
        #expect(edit.agent == provider.agent && edit.apiKey == nil)
        #expect(edit.canSave(in: [provider]))
        edit.name = "bad\0value"
        #expect(!edit.canSave(in: []))
    }

    @Test func aliasesAreLocalToAProviderAndEffortsKeepNativeOrder() {
        var draft = ModelDraft(provider: provider)
        #expect(!draft.imageInput && draft.defaultEffort == nil)
        draft.name = "org/demo-2026-12-10[1M]"
        #expect(draft.nameTaken(in: [model]))
        draft.name = "org/demo-20261210-LATEST[1m]"
        #expect(draft.nameTaken(in: [model]))
        var different = model
        different.provider = "other"
        #expect(!draft.nameTaken(in: [different]))
        draft.name = "org/demo:v1.2@a_b"
        for bad in ["0", "-2", "1.0", "02", "+2", "1e3", ""] {
            draft.context = bad
            #expect(draft.contextWindow == nil)
        }
        draft.context = " 4096 "
        #expect(draft.canSave(in: [model]))
        draft.toggleEffort("high")
        draft.toggleEffort("low")
        draft.toggleEffort("invalid")
        #expect(draft.efforts == ["low", "high"] && draft.defaultEffort == "high")
        draft.toggleEffort("high")
        #expect(draft.defaultEffort == "low")
        draft.toggleEffort("low")
        #expect(draft.defaultEffort == nil)
        draft.defaultEffort = "high"
        #expect(!draft.canSave(in: []))
        #expect(ModelDraft(provider: provider, editing: model).canSave(in: [model]))
    }

    @Test func fieldEditsKeepConflictsUntilTheUserReopens() {
        #expect(ModelServiceIssue.changed.afterFieldEdit == .changed)
        #expect(ModelServiceIssue.nameTaken.afterFieldEdit == nil)
        #expect(ModelServiceIssue.invalidKey.afterFieldEdit == nil)
        #expect(ModelServiceIssue.invalidConfig.afterFieldEdit == nil)
    }

    @Test @MainActor func providerReplacementAndHydrationDropOrphanedModels() throws {
        let record = try MockHubFixture.loadDefault().makeDomainRecord()
        let domain = DomainModel(record: record, now: { .distantPast })
        var removed = provider
        removed.id = "removed"
        var orphan = model
        orphan.provider = removed.id
        orphan.id = "orphan"
        domain.replaceServices([provider, removed], cursor: nil)
        domain.accept(model)
        domain.accept(orphan)
        #expect(domain.modelsByProvider.count == 2)
        domain.replaceServices([provider], cursor: nil)
        #expect(domain.modelsByProvider == [provider.id: [model]])

        let key = TopicKey(topic: .services)
        let item = CachedTopicItem(itemID: provider.id, sortOrder: 0, payload: try JSONValue(encoding: provider))
        let partition = CachedDomainPartition(
            topicItems: [key: [item]], topicValues: [key: try JSONValue(encoding: [orphan, model])])
        domain.hydrate(from: partition)
        #expect(domain.modelsByProvider == [provider.id: [model]])
        domain.hydrate(from: CachedDomainPartition())
        #expect(domain.modelsByProvider.isEmpty)
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func hubWritesUseOriginalVersionAndOnlyCachePublicResults() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let cache = InMemoryDomainCacheStore()
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), cache: cache, configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: server))
        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "test")
        let domain = try #require(coordinator.appStore.domain(id: record.id))
        while !(await server.watchedTopics.contains("services")) {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(domain.orderedProviders == fixture.providers)
        var new = ProviderDraft()
        new.name = provider.name
        new.config = ProviderExamples.env
        try await server.reply(CoveOps.providerCreate.name, with: ProviderCreateResult(provider: provider))
        try await coordinator.saveProvider(new, in: domain)
        #expect(domain.services[provider.id] == provider)
        let edit = ProviderDraft(editing: provider)
        try await server.reply(CoveOps.providerUpdate.name, with: ProviderCreateResult(provider: provider))
        try await coordinator.saveProvider(edit, in: domain)
        let update = try #require(await server.calls[CoveOps.providerUpdate.name]?.first)
        #expect(update["api_key"] == nil)
        #expect(try update["version"]?.decode(as: Int.self) == provider.version)
        let revision = domain.registrationRevision
        let delta = ChangedParams.services(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [provider]))
        domain.apply(delta)
        try await domain.persist(delta, to: cache)
        #expect(domain.registrationRevision > revision)

        var create = ModelDraft(provider: provider)
        create.name = model.name
        create.context = "4096"
        try await server.reply(CoveOps.modelCreate.name, with: ModelCreateResult(model: model))
        try await coordinator.saveModel(create, in: domain)
        var change = ModelDraft(provider: provider, editing: model)
        change.other = ""
        change.toggleEffort("high")
        try await server.reply(CoveOps.modelUpdate.name, with: ModelCreateResult(model: model))
        try await coordinator.saveModel(change, in: domain)
        let changed = try #require(await server.calls[CoveOps.modelUpdate.name]?.first)
        #expect(changed["default_effort"] == .null && changed["other"] == .string(""))
        #expect(try changed["version"]?.decode(as: Int.self) == model.version)

        #expect(domain.registeredModelCount(for: provider.id) == nil)
        var orphan = model
        orphan.provider = "removed"
        try await server.reply(CoveOps.modelList.name, with: ModelListResult(items: [orphan], next: "next"))
        try await server.reply(CoveOps.modelList.name, with: ModelListResult(items: [model]))
        try await coordinator.loadRegisteredModels(in: domain)
        #expect(await server.calls[CoveOps.modelList.name]?.last?["after"] == .string("next"))
        #expect(domain.registeredModelCount(for: provider.id) == 1)
        #expect(domain.modelsByProvider[orphan.provider] == nil)
        let partition = await cache.loadPartition(hubID: record.id)
        let cached = try partition.topicValues[TopicKey(topic: .services)]?.decode(as: [ProviderModel].self)
        #expect(cached == [model])
        let offline = DomainModel(record: record, now: { .distantPast })
        offline.hydrate(from: partition)
        #expect(offline.modelsByProvider[provider.id] == [model] && offline.servicesRevision == nil)
        await server.reject(CoveOps.modelList.name, name: CoveErrorName.hostUnreachable.rawValue)
        await #expect(throws: CoveCallError.self) { try await coordinator.loadRegisteredModels(in: domain) }
        #expect(domain.modelsByProvider[provider.id] == [model])
        #expect(domain.registeredModelCount(for: provider.id) == nil)
        try await server.reply(CoveOps.modelList.name, with: ModelListResult(items: []))
        try await coordinator.loadRegisteredModels(in: domain)
        #expect(domain.registeredModelCount(for: provider.id) == 0)
        domain.apply(.services(.init(cursor: Cursor(epoch: 1, seq: 3), upserts: [provider])))
        #expect(domain.registeredModelCount(for: provider.id) == nil)
        await server.reject(CoveOps.providerUpdate.name, name: CoveErrorName.invalidSecret.rawValue)
        await #expect(throws: ModelServiceIssue.invalidKey) { try await coordinator.saveProvider(edit, in: domain) }
        try await server.reply(CoveOps.modelRemove.name, with: Empty())
        try await coordinator.removeModel(model, in: domain)
        try await server.reply(CoveOps.providerRemove.name, with: Empty())
        try await coordinator.removeProvider(provider, in: domain)
        #expect(domain.services[provider.id] == nil && domain.modelsByProvider[provider.id] == nil)
        domain.apply(.stateChanged(.disconnected))
        await #expect(throws: ModelServiceIssue.unavailable) { try await coordinator.saveProvider(new, in: domain) }
        #expect(await server.calls[CoveOps.providerCreate.name]?.count == 1)
    }
}

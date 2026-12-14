import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@MainActor
struct MenuHarness {
    let server: CoordinatorMockServer
    let coordinator: AppCoordinator
    let domain: DomainModel
    let provider: Provider
    let row: CoveSession
    let detail: SessionDetailModel
    let choice: ModelSelection

    static func connected(httpTransport: (any HTTPTransport)? = nil) async throws -> MenuHarness {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let record = try fixture.makeDomainRecord()
        let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 42) })
        let coordinator = AppCoordinator(
            appStore: AppStore(domains: [domain]), credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(), wsTransport: CoordinatorMockTransport(server: server),
            httpTransport: httpTransport)
        try await coordinator.attachFixtureDomain(record, token: "test")
        while !(await server.watchedTopics.contains("services")) || !domain.isReachable
            || domain.devices.isEmpty || domain.hosts.isEmpty || domain.workspaces.isEmpty || domain.sessions.isEmpty
        {
            try Task.checkCancellation()
            await Task.yield()
        }
        let provider = try #require(fixture.providers.first)
        let row = try #require(
            fixture.sessions.first {
                $0.summary.agent.id == provider.agent && $0.archivedAt == nil && $0.summary.state.activity == .idle
            })
        let id = ScopedSessionID(domainID: domain.id, sessionID: row.summary.id)
        let detail = try #require(coordinator.detailModel(for: id))
        let choice = ModelSelection(service: provider.id, model: "team/demo", effort: "high")
        return MenuHarness(
            server: server, coordinator: coordinator, domain: domain, provider: provider, row: row,
            detail: detail, choice: choice)
    }

    var photo: DraftAttachmentItem {
        DraftAttachmentItem(
            id: "photo", name: "a.jpg", mime: "image/jpeg", sizeBytes: 1, isImage: true,
            data: Data([1]), state: .uploaded(ref: "photo-ref", partKind: .image))
    }

    func load() async throws {
        let subscription = MenuModel(name: choice.model, efforts: [], defaultEffort: nil, imageInput: true)
        let other = MenuModel(name: "other", efforts: ["medium"], defaultEffort: "medium", imageInput: true)
        let registered = MenuModel(
            name: choice.model, efforts: ["low", "high"], defaultEffort: "high", imageInput: false)
        try await server.reply(
            CoveOps.modelMenu.name,
            with:
                ModelMenuResult(items: [subscription], next: "page-2", provider: nil, name: nil))
        try await server.reply(
            CoveOps.modelMenu.name,
            with:
                ModelMenuResult(items: [other], provider: nil, name: nil))
        try await server.reply(
            CoveOps.modelMenu.name, for: provider.id,
            with:
                ModelMenuResult(items: [registered], provider: provider.id, name: provider.name))
        await detail.loadModelMenu()
    }

    func stampPrompt() async {
        await server.stampNextPrompt(.init(service: choice.service, model: choice.model, effort: choice.effort))
    }

    func pick(_ selection: ModelSelection) async throws {
        let result = SessionSwitchServiceResult(
            pending: .init(service: selection.service, model: selection.model, effort: selection.effort))
        try await server.reply(CoveOps.sessionSwitchService.name, with: result)
        await detail.setModel(selection)
    }
}

@Suite("Model menu", .timeLimit(.minutes(1))) @MainActor
struct ModelMenuTests {
    @Test func pagesUseTheRightScopeAndPreserveSameNameAcrossGroups() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        let menu = h.detail.modelMenu
        let groups = menu.groups(fallback: h.detail.composerConfig)
        #expect(groups.map(\.provider) == [nil, h.provider.id])
        #expect(groups.map(\.name) == [nil, h.provider.name])
        #expect(groups.first?.items.map(\.name) == ["team/demo", "other"])
        #expect(groups.last?.items.first?.efforts == ["low", "high"])
        let requests = try #require(await h.server.calls[CoveOps.modelMenu.name])
        #expect(requests.count == 3)
        #expect(
            requests.allSatisfy { $0["device"] == .string(h.row.device) && $0["agent"] == .string(h.provider.agent) })
        let subscription = requests.filter { $0["provider"] == nil }
        #expect(subscription.map { $0["after"] } == [nil, .string("page-2")])
        #expect(requests.filter { $0["provider"] == .string(h.provider.id) }.count == 1)
        let config = h.detail.composerConfig
        #expect(!config.modelRow(groups[0].items[0], in: groups[0], selection: h.choice).checked)
        #expect(config.modelRow(groups[1].items[0], in: groups[1], selection: h.choice).checked)
        #expect(!menu.supportsImages(h.choice))
        #expect(menu.supportsImages(ModelSelection(service: nil, model: h.choice.model, effort: nil)))

        menu.select(h.choice)
        let target = ModelMenuTarget(domain: h.domain, device: "different", agent: h.provider.agent)
        #expect(menu.launchSelection(for: target, fallback: h.detail.composerConfig) == nil)
        await menu.load(target, client: nil)
        #expect(menu.selection == nil)
        let fallback = SessionConfigOption(
            id: "model", category: .model, label: "Model", value: nil,
            choices: [.init(value: "raw", label: "Label")], settable: true)
        let only = menu.groups(fallback: ComposerConfig(options: [fallback]))
        #expect(only.count == 1 && only.first?.provider == nil && only.first?.items.first?.name == "raw")
        let signedOut = ModelMenuTarget(
            domain: h.domain, device: h.row.device, agent: h.provider.agent, needsLogin: true)
        await menu.load(signedOut, client: nil)
        #expect(!menu.subscriptionEnabled)
        #expect(menu.groups(fallback: ComposerConfig(options: [fallback])).isEmpty)
        #expect(menu.pickerState(fallback: ComposerConfig(options: [])) == .unavailable)
    }

    @Test func oldDeviceLastPageCannotReplaceTheNewDevicesGroupsOrSelection() async throws {
        let h = try await MenuHarness.connected()
        let menu = h.detail.modelMenu
        await h.server.pauseMenuPage(after: "page-2")
        let old = Task { try await h.load() }
        // The provider request proceeds while the subscription page is held.
        while true {
            let requests = await h.server.calls[CoveOps.modelMenu.name] ?? []
            if await h.server.menuPagePaused, requests.contains(where: { $0["provider"] == .string(h.provider.id) }) {
                break
            }
            try Task.checkCancellation()
            await Task.yield()
        }

        let current = ModelMenuTarget(domain: h.domain, device: "new-device", agent: h.provider.agent)
        let item = MenuModel(name: "new/model", efforts: [], defaultEffort: nil, imageInput: true)
        let subscription = ModelMenuResult(items: [item], provider: nil, name: nil)
        try await h.server.reply(CoveOps.modelMenu.name, with: subscription)
        try await h.server.reply(
            CoveOps.modelMenu.name, for: h.provider.id,
            with: ModelMenuResult(items: [], provider: h.provider.id, name: h.provider.name))
        await menu.load(current, client: h.detail.client)
        let selection = ModelSelection(service: nil, model: item.name, effort: nil)
        menu.select(selection)
        #expect(menu.groups(fallback: h.detail.composerConfig) == [subscription])
        await h.server.releaseMenuPage()
        try await old.value
        #expect(menu.groups(fallback: h.detail.composerConfig) == [subscription])
        #expect(menu.launchSelection(for: current, fallback: h.detail.composerConfig) == selection)
        #expect(!menu.failed && !menu.loading)
    }

    @Test func incompleteRefreshDoesNotResurrectADeletedProvider() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        let menu = h.detail.modelMenu
        menu.select(h.choice)
        await h.server.reject(CoveOps.modelMenu.name, name: CoveErrorName.hostUnreachable.rawValue)
        await h.server.reject(CoveOps.modelMenu.name, for: h.provider.id, name: CoveErrorName.serviceRemoved.rawValue)
        await h.detail.loadModelMenu()
        #expect(menu.failed && menu.selection == nil)
        let groups = menu.groups(fallback: h.detail.composerConfig)
        #expect(groups.count == 1 && groups.first?.provider == nil)
        #expect(groups.first?.items.first?.name == h.choice.model)
        try await h.server.reply(CoveOps.modelMenu.name, with: groups[0])
        try await h.server.reply(
            CoveOps.modelMenu.name, for: h.provider.id,
            with: ModelMenuResult(
                items: [], provider: h.provider.id, name: h.provider.name))
        await menu.retry()
        #expect(!menu.failed && menu.selection == nil)
    }

    @Test func cachedRegistrationGovernsPhotosBeforeFirstMenuAndKeepsManualFileChoice() async throws {
        let h = try await MenuHarness.connected()
        var row = h.row
        row.service = h.provider.id
        row.summary.ext = ["_cove": .object(["model": .string(h.choice.model)])]
        h.domain.apply(.sessions(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [row])))
        var model = ProviderModel(
            name: h.choice.model, contextWindow: 1000, efforts: [], defaultEffort: nil,
            imageInput: false, id: "model", provider: h.provider.id, version: 1)
        h.domain.accept(model)
        h.detail.attachments = [h.photo]
        #expect(h.detail.modelAttachments.first?.isImage == false)
        model.imageInput = true
        model.version += 1
        h.domain.accept(model)
        #expect(h.detail.modelAttachments == [h.photo])
        var manual = h.photo
        manual.sendAsFile = true
        manual.state = .uploaded(ref: "photo-ref", partKind: .attachment)
        h.detail.attachments = [manual]
        try await h.load()
        #expect(h.detail.modelAttachments.first?.isImage == false)
        try await h.pick(ModelSelection(service: nil, model: h.choice.model, effort: nil))
        #expect(h.detail.modelAttachments == [manual])
    }

    @Test func pendingSwitchIsSingleAndReversibleEvenWithTheSameModelName() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        h.detail.attachments = [h.photo]
        try await h.pick(h.choice)
        await h.detail.setModel(h.choice)
        #expect(h.detail.selectedModel == h.choice)
        #expect(h.detail.modelAttachments.first?.state == .uploaded(ref: "photo-ref", partKind: .attachment))
        #expect(h.detail.attachments == [h.photo])
        let subscription = ModelSelection(service: nil, model: h.choice.model, effort: nil)
        try await h.pick(subscription)
        #expect(h.detail.selectedModel == subscription)
        #expect(h.detail.modelAttachments == [h.photo])
        let requests = try #require(await h.server.calls[CoveOps.sessionSwitchService.name])
        #expect(requests.count == 2)
        #expect(requests.first?["session"] == .string(h.row.summary.id))
        #expect(requests.first?["service"] == .string(h.provider.id))
        #expect(requests.first?["model"] == .string(h.choice.model))
        #expect(requests.first?["effort"] == .string("high"))
        #expect(requests.last?["service"] == .null && requests.last?["effort"] == nil)
        var row = h.row
        row.service = h.provider.id
        row.summary.ext = ["_cove": .object(["model": .string("team/demo"), "effort": .string("high")])]
        h.domain.apply(.sessions(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [row])))
        #expect(h.detail.selectedModel == h.choice)
        #expect(h.detail.selectedModel.map(h.detail.composerConfig.modelLabel) == "team/demo high")
    }
}

import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Launch model selection", .timeLimit(.minutes(1))) @MainActor
struct LaunchModelTests {
    private let first = MenuModel(name: "first", efforts: ["low", "high"], defaultEffort: "high", imageInput: true)
    private let second = MenuModel(name: "second", efforts: ["low", "high"], defaultEffort: "low", imageInput: false)
    private let pick = ModelSelection(service: nil, model: "second", effort: "high")

    private func open(_ h: MenuHarness) -> NewSessionModel {
        let page = h.coordinator.newSession
        page.open(
            from: .branch(
                domainID: h.domain.id, deviceID: NewSessionModelTests.mini,
                workspaceID: NewSessionModelTests.harbor, worktreeID: NewSessionModelTests.retry))
        page.chooseAgent(h.provider.agent)
        return page
    }

    private func load(_ h: MenuHarness, _ page: NewSessionModel, _ items: [MenuModel], provider: [MenuModel] = [])
        async throws
    {
        try await h.server.reply(CoveOps.modelMenu.name, with: ModelMenuResult(items: items, provider: nil, name: nil))
        try await h.server.reply(
            CoveOps.modelMenu.name, for: h.provider.id,
            with:
                ModelMenuResult(items: provider, provider: h.provider.id, name: h.provider.name))
        await page.loadModelMenu()
    }

    @Test func choiceSurvivesChangingDeviceAndAgentWithoutCreating() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        try await load(h, page, [first, second])
        page.modelMenu.select(pick)
        page.chooseDevice(NewSessionModelTests.macBook)
        page.chooseAgent("codex")
        try await load(h, page, [first, second])
        #expect(page.selectedModel?.model == first.name)
        page.chooseAgent(h.provider.agent)
        try await load(h, page, [first, second])
        #expect(page.selectedModel == pick)
        #expect(await h.server.sessionCreateCallCount == 0)
    }

    @Test func selectingTheCurrentModelRemembersItWithoutSwitching() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        var row = h.row
        row.service = h.provider.id
        row.summary.ext = ["_cove": .object(["model": .string(h.choice.model), "effort": .string("high")])]
        h.domain.apply(.sessions(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [row])))
        try #require(h.detail.selectedModel == h.choice)
        await h.detail.setModel(h.choice)
        #expect(h.coordinator.preferences.lastModels?[h.provider.agent] == h.choice)
        #expect(await h.server.calls[CoveOps.sessionSwitchService.name] == nil)
    }

    @Test func pendingDraftSaveDoesNotReplaceANewerModelChoice() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        try await load(h, page, [first, second])
        let draft = Task.immediate { await h.coordinator.persistDraft("typing", key: "new") }
        page.modelMenu.select(pick)
        await draft.value
        #expect(h.coordinator.preferences.lastModels?[h.provider.agent] == pick)
        #expect(h.coordinator.preferences.drafts["new"] == "typing")
    }

    @Test func creationBeforeFirstMenuTaskUsesTheUnknownLoginSubscription() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        var device = try #require(h.domain.devices[NewSessionModelTests.mini])
        let index = try #require(device.node?.agents.firstIndex { $0.agent == h.provider.agent })
        device.node?.agents[index].login.state = .unknown
        h.domain.replaceDevices([device], cursor: nil)
        try await h.server.reply(
            CoveOps.modelMenu.name, with: ModelMenuResult(items: [first], provider: nil, name: nil))
        try await h.server.reply(
            CoveOps.modelMenu.name, for: h.provider.id,
            with:
                ModelMenuResult(items: [], provider: h.provider.id, name: h.provider.name))
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(CoveOps.sessionCreate.name, with: SessionCreateResult(session: session))
        page.draftText = "send"
        #expect(await page.create() != nil)
        let calls = try #require(await h.server.calls[CoveOps.sessionCreate.name])
        #expect(calls.count == 1 && calls.first?["service"] == nil)
        #expect(calls.first?["config"]?["model"] == .string(first.name))
        #expect(calls.first?["config"]?["effort"] == .string("high"))
    }

    @Test(arguments: [false, true])
    func deviceProbeDuringFirstSendUsesTheRefreshedMenuOnce(viewRefreshed: Bool) async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        var device = try #require(h.domain.devices[NewSessionModelTests.mini])
        let index = try #require(device.node?.agents.firstIndex { $0.agent == h.provider.agent })
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(CoveOps.sessionCreate.name, with: SessionCreateResult(session: session))
        let provider = ModelMenuResult(items: [], provider: h.provider.id, name: h.provider.name)
        try await h.server.reply(CoveOps.modelMenu.name, for: h.provider.id, with: provider)
        try await h.server.reply(
            CoveOps.modelMenu.name,
            with: ModelMenuResult(items: [first], next: "page-2", provider: nil, name: nil))
        let updated = ModelMenuResult(items: [second], provider: nil, name: nil)
        try await h.server.reply(CoveOps.modelMenu.name, with: updated)
        await h.server.pauseMenuPage(after: "page-2")
        page.draftText = "send"
        let creation = Task { await page.create() }
        while !(await h.server.menuPagePaused) {
            try Task.checkCancellation()
            await Task.yield()
        }
        device.node?.agents[index].models = [second]
        h.domain.replaceDevices([device], cursor: nil)
        try await h.server.reply(CoveOps.modelMenu.name, with: updated)
        try await h.server.reply(CoveOps.modelMenu.name, for: h.provider.id, with: provider)
        if viewRefreshed { await page.loadModelMenu() }
        await h.server.releaseMenuPage()
        #expect(await creation.value != nil)
        let reads = await h.server.calls[CoveOps.modelMenu.name] ?? []
        #expect(reads.filter { $0["provider"] == nil && $0["after"] == nil }.count == 2)
        let calls = try #require(await h.server.calls[CoveOps.sessionCreate.name])
        #expect(calls.count == 1)
        #expect(calls.first?["config"]?["model"] == .string(second.name))
        #expect(calls.first?["config"]?["effort"] == .string("low"))
    }

    @Test func missingModelAndMissingEffortUseDifferentFallbacks() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        try await load(h, page, [first, second])
        page.modelMenu.select(pick)
        var changed = second
        changed.efforts = ["low"]
        try await load(h, page, [first, changed])
        #expect(page.selectedModel == ModelSelection(service: nil, model: second.name, effort: "low"))
        try await load(h, page, [first], provider: [second])
        #expect(page.selectedModel == ModelSelection(service: nil, model: first.name, effort: "high"))
        try await load(h, page, [first, second])
        #expect(page.selectedModel == pick)
    }

    @Test(arguments: [DeviceAgent.Login.State.required, .expired])
    func signedOutUsesTheFirstProviderEvenWhenTheAgentOffersChoices(_ state: DeviceAgent.Login.State) async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        try await load(h, page, [first, second])
        page.modelMenu.select(pick)
        var device = try #require(h.domain.devices[NewSessionModelTests.mini])
        let index = try #require(device.node?.agents.firstIndex { $0.agent == h.provider.agent })
        device.node?.agents[index].login.state = state
        h.domain.replaceDevices([device], cursor: nil)
        try await load(h, page, [first, second], provider: [second])
        let choice = ModelSelection(service: h.provider.id, model: second.name, effort: "low")
        #expect(page.modelMenu.groups(fallback: page.config).map(\.provider) == [h.provider.id])
        #expect(page.selectedModel == choice)
        page.attachments = [h.photo]
        #expect(page.modelAttachments.first?.isImage == false && page.attachments.first?.isImage == true)
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(CoveOps.sessionCreate.name, with: SessionCreateResult(session: session))
        #expect(await page.create() != nil)
        let calls = try #require(await h.server.calls[CoveOps.sessionCreate.name])
        #expect(calls.count == 1 && calls.first?["service"] == .string(h.provider.id))
        #expect(calls.first?["config"]?["model"] == .string("second"))
        #expect(calls.first?["config"]?["effort"] == .string("low"))
        let parts = try #require(calls.first?["first_input"]?["parts"]?.arrayValue)
        #expect(parts.first?["type"] == .string("attachment"))
        #expect(parts.first?["ref"] == .string("photo-ref"))
    }

    @Test func failedMenuReadDoesNotLaunchWithACachedChoice() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        try await load(h, page, [first], provider: [second])
        let cached = ModelSelection(service: h.provider.id, model: second.name, effort: "high")
        page.modelMenu.select(cached)
        #expect(page.selectedModel == cached)
        await h.server.reject(CoveOps.modelMenu.name, name: CoveErrorName.hostUnreachable.rawValue)
        await h.server.reject(CoveOps.modelMenu.name, for: h.provider.id, name: CoveErrorName.hostUnreachable.rawValue)
        await page.loadModelMenu()
        #expect(page.modelMenu.failed)
        #expect(page.selectedModel == nil)
        try await createWithoutModel(h, page)
        #expect(h.coordinator.preferences.lastModels?[h.provider.agent] == cached)
    }

    @Test func emptyMenuHidesThePillAndOmitsTheModel() async throws {
        let h = try await MenuHarness.connected()
        let page = open(h)
        var device = try #require(h.domain.devices[NewSessionModelTests.mini])
        let index = try #require(device.node?.agents.firstIndex { $0.agent == h.provider.agent })
        device.node?.agents[index].login.state = .required
        h.domain.replaceDevices([device], cursor: nil)
        try await load(h, page, [])
        #expect(page.modelMenu.pickerState(fallback: page.config) == .unavailable)
        #expect(page.modelMenu.groups(fallback: page.config).isEmpty && page.selectedModel == nil)
        try await createWithoutModel(h, page)
    }

    private func createWithoutModel(_ h: MenuHarness, _ page: NewSessionModel) async throws {
        page.draftText = "go"
        let session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        try await h.server.reply(CoveOps.sessionCreate.name, with: SessionCreateResult(session: session))
        #expect(await page.create() != nil)
        let calls = try #require(await h.server.calls[CoveOps.sessionCreate.name])
        #expect(calls.count == 1 && calls.first?["service"] == nil)
        #expect(calls.first?["config"]?["model"] == nil && calls.first?["config"]?["effort"] == nil)
    }
}
